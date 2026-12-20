#!/usr/bin/env python3
"""Real-browser smoke test (Firefox through geckodriver, headless).

It opens the actual file from disk and checks what no static test can: that the page starts by itself (no network),
that the Content-Security-Policy lets the application work without a single violation, and that the policy really
blocks what it probes (eval and new Function, external scripts, stylesheets and images, iframes and plugin objects).
It also checks that the page carries no <base> element.

Optional, like ShellCheck and actionlint: it is skipped when selenium, firefox or geckodriver are missing, unless
REQUIRE_BROWSER=1 turns the skip into a failure; CI does not set it (no selenium there), so CI skips this test.
FIREFOX_BIN / GECKODRIVER_BIN override the lookup.
"""
from __future__ import annotations

import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
APP = ROOT / "script" / "LinuxMint-Scripter.html"

# Registered before the page's own CSP applies (it is the first script of the document in a copy used only here).
VIOLATION_LISTENER = """<script>window.__csp=[];document.addEventListener('securitypolicyviolation',function(e){window.__csp.push(e.violatedDirective+' | '+e.blockedURI);});</script>\n"""


def skip(reason: str) -> int:
    if os.environ.get("REQUIRE_BROWSER") == "1":
        print(f"FAIL  browser smoke: {reason} (REQUIRE_BROWSER=1)")
        return 1
    print(f"SKIP  browser smoke: {reason}")
    return 0


def main() -> int:
    try:
        from selenium import webdriver
        from selenium.common.exceptions import WebDriverException
        from selenium.webdriver import ActionChains
        from selenium.webdriver.common.keys import Keys
        from selenium.webdriver.firefox.options import Options
        from selenium.webdriver.firefox.service import Service
    except ImportError:
        return skip("selenium is not installed")
    firefox = os.environ.get("FIREFOX_BIN") or shutil.which("firefox")
    driver_bin = os.environ.get("GECKODRIVER_BIN") or shutil.which("geckodriver")
    if not firefox or not driver_bin:
        return skip("firefox or geckodriver not found")

    text = APP.read_text(encoding="utf-8")
    assert "cdnjs" not in text, "the page must not depend on a CDN"
    with tempfile.TemporaryDirectory(prefix="linuxmint-scripter-browser-") as tmp:
        probe = Path(tmp) / "app.html"
        probe.write_text(text.replace("<head>\n", "<head>\n" + VIOLATION_LISTENER, 1), encoding="utf-8")
        options = Options()
        options.binary_location = firefox
        options.add_argument("-headless")
        options.set_preference("network.proxy.type", 0)
        profile_home = Path(tmp) / "home"
        profile_home.mkdir()
        os.environ["HOME"] = str(profile_home)
        driver = webdriver.Firefox(options=options, service=Service(driver_bin, log_output=str(Path(tmp) / "gecko.log")))
        try:
            driver.set_window_size(1440, 900)
            driver.get(probe.as_uri())
            run = driver.execute_script
            report = {}

            # 1. starts alone, with the whole editor stack
            report["codemirror"] = run("return typeof CodeMirror === 'function' ? CodeMirror.version : null")
            assert report["codemirror"] == "5.65.16", f"embedded CodeMirror did not load: {report['codemirror']}"
            modes = run("return ['shell','python','yaml','toml'].filter(m => !CodeMirror.modes[m])")
            assert not modes, f"editor modes missing: {modes}"
            assert run("return typeof CodeMirror.commands.find === 'function' && typeof CodeMirror.prototype.openDialog === 'function'"), "search add-ons missing"
            assert run("return document.querySelectorAll('.CodeMirror').length") == 1, "the editor was not created"
            assert run("return document.querySelector('select') && document.querySelector('select').options.length > 1"), "quick templates not populated: start-up aborted"
            assert run("return /Connecting to an OpenAI|Conectando con un servidor/.test(document.body.innerText)"), "welcome message missing: start-up aborted"
            assert run("return document.fonts.check('14px Inter') && document.fonts.check('14px \"JetBrains Mono\"')"), "embedded fonts not usable"

            # 2. a few interactions run without a single policy violation
            run("document.querySelector('.CodeMirror').CodeMirror.setValue('#!/usr/bin/env bash\\necho \"hello\"\\n')")
            run("CodeMirror.commands.find(document.querySelector('.CodeMirror').CodeMirror)")
            run("document.querySelectorAll('button').forEach(b => { if (/settings|ajustes/i.test((b.title || '') + (b.getAttribute('aria-label') || ''))) b.click(); })")
            violations = run("return window.__csp")
            assert not violations, "policy violations during normal use: " + "; ".join(violations)

            # 2b. a NEW encryption password needs at least 8 characters; opening a file accepts any length
            run("window.__pw = 'pending'; openPasswordModal({title: 'T', label1: 'L', needsConfirm: true, hint: ''}).then(v => { window.__pw = v; });")
            run("document.getElementById('pwdModalInput1').value = 'short'; document.getElementById('pwdModalInput2').value = 'short'; document.getElementById('btnConfirmPassword').click();")
            assert run("return window.__pw") == "pending", "a 5-character password was accepted for a new encrypted file"
            assert run("return /at least 8|al menos 8/.test(document.getElementById('pwdModalHint').textContent)"), "the minimum-length message is missing"
            run("document.getElementById('pwdModalInput1').value = 'long-enough'; document.getElementById('pwdModalInput2').value = 'long-enough'; document.getElementById('btnConfirmPassword').click();")
            assert run("return window.__pw") == "long-enough", "a valid password was not accepted"
            run("window.__pw = 'pending'; openPasswordModal({title: 'T', label1: 'L', needsConfirm: false, hint: ''}).then(v => { window.__pw = v; });")
            run("document.getElementById('pwdModalInput1').value = 'abc'; document.getElementById('btnConfirmPassword').click();")
            assert run("return window.__pw") == "abc", "opening an older file must accept a short password"
            assert not run("return window.__csp"), "policy violations while using the password dialog: " + "; ".join(run("return window.__csp"))

            # 2c. "Delete local data" with a real Escape key, stacked above Settings; a partial wipe keeps the rest; a full wipe
            # reloads the page and nothing may be written back (the start-up and the connection poll must not recreate keys).
            stored = "return Object.keys(localStorage).filter(k => k.indexOf('mintforge_') === 0).sort()"
            pause = lambda ms: driver.execute_async_script("setTimeout(arguments[arguments.length - 1], arguments[0])", ms)
            shown = lambda element_id: run("return document.getElementById(arguments[0]).classList.contains('show')", element_id)
            click = lambda element_id: run("document.getElementById(arguments[0]).click()", element_id)
            assert run(stored) == [], "start-up wrote to localStorage before anything was saved: " + str(run(stored))
            run("localStorage.setItem('mintforge_settings_v1', JSON.stringify({provider: 'local', baseUrl: 'http://localhost:1234/v1', model: 'demo'}));"
                "localStorage.setItem('mintforge_history_v1', JSON.stringify([{id: 'h1', title: 'A', prompt: 'p', code: 'echo 1', lang: 'bash', ts: 1, versions: [{code: 'echo 1', lang: 'bash', ts: 1}]}]));"
                "localStorage.setItem('mintforge_ui_lang_v1', 'en');")
            driver.get(probe.as_uri())
            assert run("return typeof CodeMirror === 'function'"), "the page did not restart"
            run("window.__marker = 42; document.getElementById('apiKeyInputLocal').value = 'sk-test-123';")
            click("btnSettings"); click("btnOpenWipe"); pause(100)
            assert shown("wipeOverlay") and shown("settingsOverlay"), "the Delete dialog did not open above Settings"
            assert run("return document.activeElement.id") == "btnCancelWipe", "the initial focus of the Delete dialog must be Cancel"
            counts = run("return ['Settings', 'History', 'Keys'].map(n => document.getElementById('wipeCount' + n).textContent.trim())")
            assert counts == ["Saved", "1", "1"], f"unexpected inventory in the Delete dialog: {counts}"
            ActionChains(driver).send_keys(Keys.ESCAPE).perform(); pause(100)
            assert not shown("wipeOverlay") and shown("settingsOverlay"), "Escape must close only the Delete dialog"
            click("btnOpenWipe"); pause(50)
            click("wipeCatSettings"); click("wipeCatKeys"); click("btnConfirmWipe"); pause(150)
            assert run(stored) == ["mintforge_settings_v1", "mintforge_ui_lang_v1"], f"a history-only wipe left: {run(stored)}"
            assert run("return window.__marker") == 42, "a history-only wipe must not reload the page"
            click("btnOpenWipe"); pause(50); click("btnConfirmWipe")
            deadline = time.time() + 20
            while True:
                try:
                    if run("return window.__marker === undefined && document.readyState === 'complete' && typeof CodeMirror === 'function'"):
                        break
                except WebDriverException:
                    pass  # the page is being replaced
                assert time.time() < deadline, "the page did not reload after deleting the settings"
                time.sleep(0.2)
            pause(1500)
            assert run(stored) == [], "something was written back after Delete local data: " + str(run(stored))
            assert not run("return window.__csp"), "policy violations while using the Delete dialog: " + "; ".join(run("return window.__csp"))

            # 3. the policy really bites (each probe must be blocked and reported)
            probes = {
                "eval": "try { eval('1+1'); return 'ALLOWED'; } catch (e) { return 'blocked'; }",
                "new Function": "try { new Function('return 1')(); return 'ALLOWED'; } catch (e) { return 'blocked'; }",
                "external script": "var s = document.createElement('script'); s.src = 'https://example.invalid/x.js'; document.head.appendChild(s); return 'sent';",
                "plugin object": "var o = document.createElement('object'); o.data = 'https://example.invalid/x'; document.body.appendChild(o); return 'sent';",
                "iframe": "var f = document.createElement('iframe'); f.src = 'https://example.invalid/'; document.body.appendChild(f); return 'sent';",
                "external image": "var i = new Image(); i.src = 'https://example.invalid/x.png'; return 'sent';",
                "external stylesheet": "var l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'https://example.invalid/x.css'; document.head.appendChild(l); return 'sent';",
            }
            # The probes run as a script of the page itself: WebDriver's own sandbox is not subject to the page's policy.
            def page(code: str):
                run("var s = document.createElement('script'); s.textContent = 'window.__probe = (function(){' + arguments[0] + '})();'; document.head.appendChild(s); s.remove();", code)
                return run("return window.__probe")

            outcome = {name: page(code) for name, code in probes.items()}
            for name in ("eval", "new Function"):
                assert outcome[name] == "blocked", f"the policy lets {name} run"
            driver.execute_async_script("setTimeout(arguments[arguments.length - 1], 800)")
            seen = " ".join(run("return window.__csp"))
            for directive, name in (("script-src", "external script"), ("object-src", "plugin object"), ("frame-src", "iframe"), ("img-src", "external image"), ("style-src", "external stylesheet")):
                assert directive in seen, f"{name} was not blocked by {directive}; reports: {seen}"
            assert run("return document.querySelectorAll('base').length") == 0
            report["blocked"] = sorted(outcome)
            print(f"PASS  browser smoke: Firefox {driver.capabilities.get('browserVersion')} starts offline with CodeMirror {report['codemirror']}, "
                  f"0 CSP violations in normal use, the Delete dialog leaves nothing behind, {len(probes)} hostile probes blocked")
            return 0
        finally:
            driver.quit()


if __name__ == "__main__":
    try:
        sys.exit(main())
    except AssertionError as error:
        print(f"FAIL  browser smoke: {error}")
        sys.exit(1)
