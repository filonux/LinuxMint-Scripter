<p align="center">
 <img src="assets/linuxmint-scripter.png" width="128" alt="Icono de LinuxMint Scripter para Linux Mint">
 <img src="assets/linux-scripter.png" width="128" alt="Icono de LinuxMint Scripter para Linux">
</p>
<h1 align="center">LinuxMint Scripter</h1>
<p align="center">
 Escribe, planifica, crea, guarda, audita, despliega y entiende scripts para Linux con el modelo de IA que elijas.<br>
 Un único archivo HTML que no ejecuta nada en tu equipo: un script es solo texto hasta que lo ejecutas tú.
</p>
<p align="center">
 <a href="README.md">English</a> · <b>Español</b>
</p>
<p align="center">
 <a href="LICENSE.txt"><img src="https://img.shields.io/badge/licencia-GPLv3-3b82f6.svg" alt="Licencia GPLv3"></a>
 <img src="https://img.shields.io/badge/versi%C3%B3n-5.0.0-22c55e.svg" alt="Versión 5.0.0">
 <img src="https://img.shields.io/badge/hecho%20para-Linux%20Mint%2022.3%20%2F%2027%20previa%20%7C%20Linux-22c55e.svg" alt="Hecho para Linux Mint 22.3 y 27 previa, y para Linux">
 <img src="https://img.shields.io/badge/arquitectura-100%25%20en%20el%20cliente-3b82f6.svg" alt="Arquitectura 100% en el cliente">
</p>

**LinuxMint Scripter es un taller de scripts para Linux con IA, no solo un revisor.** Es un único archivo HTML (sin frameworks ni paso de compilación) que sirve para Linux en general y está afinado para Linux Mint. La interfaz está en español o en inglés.

- **Escribe, audita y lee.** Describe una tarea y obtén un script nuevo y su documentación, cada uno en su pestaña, o sube el tuyo y usa el programa como lector de código: pregunta por cualquier línea o pide que lo audite y lo corrija.
- **Compruébalo de verdad.** Avisos de peligro mientras escribes, una revisión iterativa del modelo y un análisis con ShellCheck, Ruff o las herramientas del propio lenguaje en tu equipo, en [13 lenguajes de script y HTML](#lenguajes-de-script).
- **Trabaja por pasos.** El [plan agéntico](#plan-agéntico) marca cada paso, las [skills](#skills) dicen al modelo cómo hacer cada tarea y los [workflows](#workflows-una-skill-en-cada-paso) usan una en cada paso.
- **Conserva la memoria.** El [Historial](#historial-y-proyectos) guarda tus proyectos y sus versiones. [Bitácora Dev](#memoria-de-proyecto-con-bitácora-dev) añade una memoria larga de proyectos y skills, y [`extra-skills/Dev-Log.json`](extra-skills/Dev-Log.json) es una base de datos lista para cargar.
- **Se adapta al modelo.** Cinco [niveles de esfuerzo](#nivel-de-esfuerzo) le sacan más partido, y los [tamaños de modelo](#controles-de-la-respuesta) ajustan el contexto y la longitud de la respuesta a los modelos pequeños.
- **Despliega.** Instalador y desinstalador con tarea cron o servicio systemd opcionales, también en la carpeta de [Scriptya](#gestionarlo-con-scriptya), a mano o por medio del [agente](#agente-en-el-chat).
- **Compara.** Envía un mismo prompt a dos modelos a la vez y lleva al editor el script que prefieras.

El modelo lo eliges tú: un servidor local (LM Studio, Ollama), cualquier API en la nube compatible con OpenAI o Anthropic, con tu propia clave y sin servidor intermedio. **La página no ejecuta nada en tu equipo:** un script es solo texto hasta que lo ejecutas tú.

## Índice

- [Demo](#demo)
- [Capturas de pantalla](#capturas-de-pantalla)
- [Compatibilidad](#compatibilidad)
- [Requisitos](#requisitos)
- [Instalación](#instalación)
- [Primeros pasos](#primeros-pasos)
- [Funciones](#funciones)
- [Agentes de IA y Bitácora Dev](#agentes-de-ia-y-bitácora-dev)
- [Ajustes y proveedores](#ajustes-y-proveedores)
- [Privacidad y seguridad](#privacidad-y-seguridad)
- [Limitaciones conocidas](#limitaciones-conocidas)
- [Tests](#tests)
- [Contribuir](#contribuir)
- [Licencia](#licencia)

## Demo

**Por Filonux: interfaz de Linux Mint**

<video src="assets/demo.mp4" controls preload="metadata" width="100%">
  <p><a href="assets/demo.mp4">Ver la demo de Linux Mint de Filonux (demo.mp4)</a></p>
</video>

https://github.com/user-attachments/assets/f88b76d5-b1c1-4ea1-8bf8-246ca5cbbf68

**Por Filonux: interfaz de Linux**

<video src="assets/demo-1.mp4" controls preload="metadata" width="100%">
  <p><a href="assets/demo-1.mp4">Ver la demo de Linux de Filonux (demo-1.mp4)</a></p>
</video>

https://github.com/user-attachments/assets/423479e9-dff0-4597-bc0e-a6e3287d0c09

**Con un agente de IA, Bitácora Dev y Scriptya**

<video src="assets/demo-DevLog-Scriptya.mp4" controls preload="metadata" width="100%">
  <p><a href="assets/demo-DevLog-Scriptya.mp4">Ver la demo con Bitácora Dev y Scriptya (demo-DevLog-Scriptya.mp4)</a></p>
</video>

https://github.com/user-attachments/assets/9257fbb5-586a-4e5d-9480-f15388b75a2e

## Capturas de pantalla

![Pestaña Linux Mint al abrir el programa, con el menú de lenguajes y el panel Plan abiertos](assets/Screenshots/ES/1-screenshot-es-linuxmint.png)

Pestaña **Linux Mint** al abrir el programa, con el **menú de lenguajes** desplegado: **Auto** y los [lenguajes de script](#lenguajes-de-script) en tres grupos (Scripting, Web y Node.js, Compilados). Junto al chat, el panel **Plan** está abierto y aún vacío: ofrece activar el plan agéntico. Bajo el chat están la versión de Mint, el lenguaje, las plantillas rápidas, los interruptores (plan agéntico, Skills, comparación, modo verificación, Plantilla Terminal) y el nivel de esfuerzo.

![Pestaña Linux Mint con un script generado, el menú Skills y el plan terminado](assets/Screenshots/ES/2-screenshot-es-linuxmint-active.png)

Con el [plan agéntico](#plan-agéntico) activado, una petición en lenguaje natural devuelve el script y su explicación, listo para copiar, guardar, buscar, revisar, analizar o instalar. El panel **Plan** lista los cuatro pasos, cada uno marcado con su nota, y **Salidas** debajo. El menú **Skills** está desplegado con las [skills incluidas](#skills) por grupos (la lista se desplaza). La barra superior muestra el modelo conectado y su latencia.

![Pestaña Linux con Ubuntu como destino, con el menú de lenguajes y el panel Plan abiertos](assets/Screenshots/ES/3-screenshot-es-linux.png)

![Pestaña Linux con un script para Ubuntu, el menú Skills y el plan terminado](assets/Screenshots/ES/4-screenshot-es-linux-active.png)

![Ajustes en la pestaña Linux Mint: tarjetas Conectar Agente de IA, Agente en el chat, Bitácora Dev y Scriptya](assets/Screenshots/ES/5-screenshot-es-linuxmint-settings.png)

**Ajustes**: cuatro tarjetas, una bajo otra en el programa y cortadas aquí en tres bloques: [Conectar Agente de IA](#conectar-agente-de-ia) y [Agente en el chat](#agente-en-el-chat), [Bitácora Dev](#memoria-de-proyecto-con-bitácora-dev) (desactivada por defecto; aquí activada y sin conectar) y [Scriptya](#gestionarlo-con-scriptya) (si se añade su cabecera de menú al guardar o instalar).

![Ajustes en la pestaña Linux: las mismas cuatro tarjetas](assets/Screenshots/ES/6-screenshot-es-linux-settings.png)

## Compatibilidad

### Sistemas de destino

El primer control sobre la caja del mensaje elige el sistema para el que se escriben tus próximas peticiones; cambiar de pestaña no borra nada. El prompt lleva los datos de ese sistema, así que el modelo usa su gestor de paquetes y sus convenciones, no costumbres de Debian. En Linux Mint dependen de la versión: Nemo, Snap bloqueado, Flatpak listo, `mintupdate-cli`, Timeshift y Python 3.12 en la 22.3; sudo-rs, una sesión Wayland que ya no es experimental y Python 3.14 en la 27.

| Pestaña | Opción | Notas |
|---|---|---|
| **Linux Mint** (verde) | **22.3 «Zena»** (actual, predeterminada) | Base Ubuntu 24.04, Cinnamon, `apt` |
| | **27 «Adrien»** (previa) | Base Ubuntu 26.04, Cinnamon 6.8. Sus datos proceden de anuncios previos a la salida y pueden cambiar; si tu sistema es distinto, díselo al modelo y se fiará de ti |
| **Linux** (ámbar) | Ubuntu | También Pop!_OS, Zorin, elementary. `apt` |
| | Debian | Estable, Raspberry Pi OS. `apt` |
| | Fedora | Workstation, Server. `dnf` |
| | Arch Linux | También Manjaro, EndeavourOS, CachyOS. `pacman` |
| | openSUSE | Leap y Tumbleweed. `zypper` |
| | Compatibles con RHEL | Rocky Linux, AlmaLinux, RHEL. `dnf` |
| | Otra / POSIX genérica | Cualquier otra distribución. No asume gestor de paquetes, sistema de init ni rutas |

La versión de Mint, la pestaña abierta y la distribución se recuerdan, y el catálogo de **Comandos** sigue a la distribución.

### Lenguajes de script

**Auto** deja que el modelo elija. Las demás opciones son una preferencia que sigue salvo que el lenguaje sea claramente inadecuado.

| Lenguaje | Extensión | Avisos bajo el editor | Se analiza con |
|---|---|---|---|
| Bash | `.sh` | Peligro y sintaxis | ShellCheck |
| Python 3 | `.py` | Peligro y sintaxis | Ruff |
| JavaScript (Node.js) | `.js` | Peligro y sintaxis | `node` |
| TypeScript (Node.js) | `.ts` | Peligro y sintaxis | `node` 22.13 o posterior |
| Go | `.go` | Peligro y sintaxis | `go vet` |
| PHP | `.php` | Peligro y sintaxis | `php` |
| Perl | `.pl` | Solo peligro | `perl`, solo con `--allow-perl-c` |
| Rust | `.rs` | Peligro y sintaxis | `rustc` |
| Ruby | `.rb` | Peligro y sintaxis | `ruby` |
| Lua | `.lua` | Peligro y sintaxis | `luac` |
| C | `.c` | Peligro y sintaxis | `gcc` |
| C++ | `.cpp` | Peligro y sintaxis | `g++` |
| Java | `.java` | Peligro y sintaxis | `javac` |
| HTML | `.html` | Ninguno | Nada: una página no ejecuta nada |

- Rust (solo la biblioteca estándar), C y C++ son un único archivo fuente, sin proyecto Cargo, Make ni CMake; el instalador lo compila.
- Go y Java se instalan como código fuente y se ejecutan con `go run` y `java`, así que necesitan las herramientas de Go y un JDK.
- Ejecutar un `.ts` requiere Node.js 22.18 o posterior. Muchos paquetes de las distribuciones son más antiguos, y el chat lo avisa cuando ocurre.
- HTML se guarda tal cual: sin línea de intérprete, cabecera de Scriptya, avisos, análisis ni **Instalar**. El modelo recibe reglas propias: un único archivo autocontenido que funciona sin conexión.

### Navegador

Cualquier navegador moderno (Chrome, Firefox, Edge…). No se instala nada en el equipo.

## Requisitos

- Un navegador moderno.
- Un modelo: un servidor local (LM Studio, Ollama), normalmente sin clave, o una API en la nube compatible con OpenAI o la API de Anthropic, con tu clave. Un modelo local no necesita internet.
- Para el **Análisis**: una terminal con Bash 4.4 o posterior, `curl` o `wget` (la primera ejecución descarga ShellCheck y Ruff) y el intérprete o compilador de cada lenguaje que quieras comprobar.

## Instalación

### Ejecutarlo directamente

Clona o descarga este repositorio y abre `script/LinuxMint-Scripter.html` en el navegador (doble clic, o `xdg-open script/LinuxMint-Scripter.html`). No hay nada que instalar, pero un `.html` suelto no tiene lanzador ni icono propios. Eso lo resuelve Scriptya.

### Gestionarlo con Scriptya

[**Scriptya**](https://github.com/filonux/Scriptya), también de **Filonux**, es un menú que lanza, instala, desinstala y cambia el icono de scripts y de páginas HTML independientes. Convierte LinuxMint Scripter en una aplicación con su propio icono en el menú de Cinnamon y en el escritorio. Es un único archivo `.sh` sin dependencias obligatorias:

```bash
git clone https://github.com/filonux/Scriptya.git
cd Scriptya/script
./scriptya.sh --install
```

| Tarea | Cómo |
|---|---|
| **Lanzar** | Pon `LinuxMint-Scripter.html` en tu carpeta de scripts de Scriptya (por defecto `$HOME/Scripts`) y ejecútalo desde el menú |
| **Instalar como aplicación** | **Install Scripts** en el menú, o `scriptya --icons`: eliges la página, un icono y el acceso directo (menú, escritorio o ambos) |
| **Cambiar el icono** | **Change Icon**, por ejemplo `assets/linuxmint-scripter.png` o `assets/linux-scripter.png`; hay alternativas verdes y ámbar en `assets/Icons-Linux-Mint/` y `assets/Icons-Linux/` |
| **Actualizar** | Sustituye el archivo HTML que lanzas: `git pull` si lo abres desde el clon, o copia el archivo nuevo sobre el tuyo. `scriptya --update` actualiza Scriptya, no esta aplicación |
| **Desinstalar** | **Uninstall Scripts**, o `scriptya --uninstall-icons` |
| **Desde Nemo** | Clic derecho sobre el archivo HTML, con **Nemo Integration** activada en Scriptya |
| **Nombre y descripción** | **Insert Metadata** añade comentarios `MENU`, `DESCRIPTION`, `CONFIRM`, `ORDER` e `ICON` al principio de la página. Edita el archivo, así que sáltatelo si actualizas con `git pull` |

Si mueves el archivo, quita la entrada antigua y vuelve a instalarlo. Scriptya también recibe lo que genera LinuxMint Scripter: consulta [Despliegue](#despliegue).

### Desinstalación

Borra `script/LinuxMint-Scripter.html` (o la carpeta del repositorio) y limpia los datos del sitio de la página en el navegador para eliminar ajustes e historial. Si la instalaste como aplicación, quita antes esa entrada con Scriptya. Los scripts que desplegaste con **Instalar** se quedan donde los pusiste: quítalos, con su entrada de cron o unidad de systemd, con el desinstalador que ofrece el diálogo Instalar.

## Primeros pasos

1. Abre la aplicación y pulsa **Ajustes**.
2. Elige proveedor. **Local**: un preajuste (LM Studio, Ollama) o tu propia dirección. **Nube**: un servicio (OpenAI, Anthropic (Claude), OpenRouter, Hugging Face, Google, Groq, Mistral AI, xAI Grok, DeepSeek, Together AI) y su clave.
3. Pulsa **Comprobar conexión y modelos**, elige un modelo y pulsa **Guardar ajustes**. El campo **modelo** de la barra superior lo cambia después.
4. Elige la pestaña **Linux Mint** con su versión, o la pestaña **Linux** con tu distribución. Si quieres, fija el lenguaje y el [nivel de esfuerzo](#nivel-de-esfuerzo).
5. Describe lo que necesitas, o usa una plantilla rápida, y pulsa **Enviar**. El script aparece en el editor.
6. Mira los avisos bajo el editor, revísalo (un fragmento, el script entero o el [Análisis](#análisis-con-herramientas-reales)) y **Guárdalo** o pulsa **Instalar**.

Para ver el programa con trabajo ya hecho, importa un [historial de ejemplo](#historial-y-proyectos).

## Funciones

El chat está a la izquierda y el editor de scripts a la derecha. La **Ayuda** integrada (barra superior) explica cada control.

### Chat y generación

Los controles sobre la caja del mensaje dan forma a tu próxima petición. El sistema de destino, el lenguaje, el nivel de esfuerzo y la Plantilla Terminal se recuerdan; el Plan agéntico y el Modo verificación se desactivan al recargar la página.

| Control | Qué hace |
|---|---|
| **Sistema de destino** | La versión de Linux Mint o, en la pestaña Linux, la distribución ([Compatibilidad](#compatibilidad)) |
| **Lenguaje del script** | **Auto** o una preferencia ([Lenguajes de script](#lenguajes-de-script)) |
| **Plantillas rápidas** | Ponen una petición ya preparada en la caja sin enviarla: paquetes, tarea programada, copia de seguridad, servicio systemd, red, limpieza, monitorización, instantánea con Timeshift, informe del sistema, ordenar una carpeta, ejecutar al iniciar sesión, firewall básico. Cada una lleva una descripción breve bajo su nombre. **Crear plantilla…** añade las tuyas (un nombre, una descripción opcional y el texto; hasta 30) en **Mis plantillas**: se quedan en este navegador y viajan con el historial exportado |
| **Nivel de esfuerzo**, **Plan agéntico** | Véanse más abajo |
| **Modo verificación** | El modelo explica cada línea del script en el chat, fuera del bloque de código. Con el Plan agéntico, una sola vez, al terminar el plan |
| **Plantilla Terminal** | Comandos de terminal listos para pegar en lugar de un script. Desactiva el selector de lenguaje y el Plan agéntico |
| **Comparar modelos** | Envía el mismo texto a dos conexiones y muestra ambas respuestas con su tiempo de respuesta; **Usar esta versión** carga una en el editor |
| **Subir archivos** | Scripts y documentos de texto (`.txt`, `.md`) de hasta 10 MB, para revisarlos o entenderlos con el modelo (el editor guarda el archivo entero; el modelo recibe los primeros 60.000 caracteres y lee el resto con `script.get`), e imágenes (PNG, JPG, WebP, GIF; 4 por mensaje, 5 MB cada una) para modelos con visión. Ctrl+V pega una imagen |
| **Enviar / Detener** | Intro envía y Mayús+Intro añade una línea. **Detener** corta la respuesta y conserva lo que ya había llegado |

Cada mensaje tiene **Copiar** y **Editar**. **Nuevo chat** guarda el trabajo y empieza otro, **Limpiar todo** vacía el chat y el editor sin tocar el Historial, y **Exportar chat** descarga la conversación, con sus scripts, planes y análisis, como Markdown, texto plano, Word o PDF.

### Nivel de esfuerzo

Fija cuánto se le pide hacer al modelo.

| Nivel | Qué se le pide al modelo |
|---|---|
| **Auto** | Solo las reglas esenciales: el modelo decide cuánto esfuerzo necesita la tarea |
| **Bajo** | Un script completo con dos líneas de notas como máximo. Lo más rápido y barato, bueno para modelos pequeños |
| **Medio** | Equilibrado. El predeterminado |
| **Extra** | Primero un enfoque breve, después el script y una lista final de lo verificado y lo supuesto. Más lento |
| **Max** | Extra más una autoauditoría de casos límite y rutas de fallo, una opción de simulación (dry-run) y una vía de reversión para todo lo destructivo, y los riesgos que quedan. El más lento, para modelos grandes |

Al editar un fragmento o revisar un script no se añaden enfoque, lista, dry-run ni reversión. El nivel también mueve el número de pasadas de revisión de **Ajustes**: una menos en Bajo y una más en Max (siempre de 1 a 3).

### Plan agéntico

Marca **Plan agéntico** antes de enviar. En una sola petición, el modelo escribe un plan con los pasos que el trabajo necesite (no hay un número fijo) y lo recorre: cada paso se marca con una nota breve y el script se escribe en vivo en el editor. Un resultado que conserva menos de un cuarto del script que tenías va a una pestaña nueva, y tu script queda como estaba.

- **Panel Progreso.** Sigue el plan junto al chat, y el botón **Plan** de la cabecera del chat lo abre o lo pliega. **Salidas** lista el script y el plan como archivo Markdown.
- **Varios planes.** Desde el segundo plan de un chat, unas teclas numeradas devuelven cualquiera al panel.
- **Detener, reorientar y retomar.** **Detener** marca como detenido el paso en curso y ofrece **Retomar**. **Enviar** con un texto nuevo reorienta: la respuesta sigue con tu cambio y el plan nuevo lista solo lo que falta.
- **Seguir otro día.** Descarga el plan en `.md` y adjúntalo de nuevo con **Subir archivos**: continúa desde el primer paso no hecho.
- Con el **Modo verificación** el script se explica una vez, al final. La Plantilla Terminal desactiva el plan. Algunos modelos pequeños ignoran el formato del plan y recibes una respuesta normal.

### Skills

Una [skill](docs/SKILLS.md) (en inglés) es una guía corta que el modelo sigue para un tipo de trabajo. Pulsa **Skills**, junto a **Plan agéntico**, y elige una: se aplica desde tu siguiente petición, y **Apagar** la apaga. Una skill que hayas subido sigue en la lista hasta que pulses **Olvidar**. Con el plan agéntico activado también viaja, pero no se ejecuta ninguna herramienta. No viaja con la Plantilla Terminal ni el nivel **Apagado** del Agente en el chat.

- **Diez integradas:** `new-script`, `document-script`, `audit-script`, `review-and-fix`, `debug-failure`, `real-analysis`, `refactor-from-findings`, `dry-run-first`, `deploy-scriptya` y `resume-memory`.
- **Las tuyas:** **Subir skill (.md)** añade hasta ocho, que se guardan en este navegador y en el historial exportado. Las escritas para otros asistentes se importan tal cual (hasta 48 KB).
- **En Bitácora Dev:** **Bitácora Dev…**, en el mismo menú, lista las skills guardadas en su proyecto `Skills`; puedes usar una o guardar allí una tuya, después de revisar el texto con tus claves y rutas personales sustituidas.

### Workflows: una skill en cada paso

Un workflow es un plan en el que cada paso sigue una [skill](docs/SKILLS.md) y dice cómo saber que está hecho. El chat lo escribe con el **Plan agéntico** apagado, la Plantilla Terminal desactivada y **Cuando el modelo pide una acción** (Ajustes) distinto de **Apagado**.

Pídelo, con tu script de copia de seguridad en el editor:

```text
Prepara un plan con las skills audit-script y después review-and-fix para este script de copia de seguridad
```

Nombra las skills que quieras y el plan las sigue en ese orden. Si no nombras ninguna («prepara un plan con skills para auditar este script y corregirlo»), el modelo elige una para cada paso entre las integradas y las tuyas.

Aparece la tarjeta del plan y no se ejecuta nada. **Descargar .md**, en la tarjeta, lo guarda como este archivo (aquí se omiten la línea de progreso y la leyenda):

```markdown
# Plan — backup

Petición: Auditar el script de copia de seguridad y corregir lo que encuentre la auditoría

Skills: audit-script, review-and-fix

- [ ] 1. Auditar el script
  Skill: audit-script
  Done when: `scan.run` da cada hallazgo con su línea
- [ ] 2. Corregir lo que encontró la auditoría
  Skill: review-and-fix
  Done when: `scan.run` no deja ningún hallazgo alto
```

Pulsa **Retomar** en la tarjeta, lee los pasos en **Aprobar el workflow** y pulsa **Aprobar**. El programa envía entonces una petición por paso, cada una con la skill de ese paso; cada acción aparece como tarjeta en el chat y pregunta antes donde tu nivel lo diga. Un paso queda marcado cuando al menos una de sus herramientas funcionó, el último resultado no es un error y la respuesta no dice `Not done:`; si el resultado cumple `Done when:` lo juzga el modelo. Un paso sin confirmar tiene hasta 3 intentos; después la ejecución se detiene y **Retomar** sigue desde ahí.

Un archivo como este, escrito a mano o guardado antes, se ejecuta igual: adjúntalo con **Subir archivos** y pulsa **Enviar**.

### Editor y revisión

El editor resalta todos los lenguajes de la lista y mantiene hasta 12 scripts y documentos en pestañas.

- **Copiar, Guardar y Vaciar.** **Guardar** descarga el archivo con la extensión de su lenguaje y puede añadir la línea del intérprete que falte. Marca **Añadir la cabecera de menú de Scriptya** para incluir el bloque que lee Scriptya. **Vaciar** deja el editor vacío sin preguntar; el Historial se conserva.
- **Buscar y Reemplazar.** Busca mientras escribes y reemplaza una coincidencia o todas en un paso que se puede deshacer, con mayúsculas y expresiones regulares.
- **Revisar un fragmento.** Selecciona líneas, haz clic en un número de línea o pulsa **Alt+Intro**, y elige **Revisar**, **Corregir** o **Preguntar**. Revisar y Preguntar responden en el chat, con el código para **Aplicar a la selección** o **Copiar**. Corregir reescribe las líneas seleccionadas mientras llega la respuesta y deja un **Deshacer**.
- **Revisión iterativa.** Audita y corrige el script entero en 1 a 3 pasadas (2 por defecto). Cada pasada cambia solo lo que difiere, es un solo Deshacer y se guarda como versión en el Historial; la revisión termina con una puntuación sobre 10. Una pasada cortada o detenida se retira, y una que cambia de lenguaje o conserva menos de un cuarto del script va a una pestaña nueva.
- **Avisos.** Bajo el editor, actualizados tras cada cambio: los comandos destructivos en rojo (por ejemplo `rm -rf` sobre una ruta amplia) y los posibles problemas de sintaxis en ámbar. Ambos son heurísticas locales; la comprobación real es el [Análisis](#análisis-con-herramientas-reales).

### Análisis con herramientas reales

La página no ejecuta nada, así que el **Análisis** funciona en tres pasos:

1. En el diálogo **Análisis del código**, descarga **scripter-lint.sh** y tu script, y ejecuta en una terminal el comando que aparece.
2. Pega en el diálogo lo que imprime, o pulsa **Cargar un archivo**.
3. Pulsa **Mostrar en el chat**: cada hallazgo enlaza a su línea y ofrece **Copiar** y **Corregir con IA**, que reescribe solo lo que cambia, en un solo Deshacer. Con líneas seleccionadas, corrige solo esas.

- **Herramientas.** ShellCheck 0.11.0 para Bash y sh y Ruff 0.17.4 para Python, descargados en la primera ejecución (x86_64 y aarch64), comprobados contra un SHA-256 fijado y guardados en `~/.cache/linuxmint-scripter/tools`. Los demás lenguajes usan lo que tenga tu sistema: `node`, `go`, `php`, `perl`, `ruby`, `rustc`, `luac`, `gcc`, `g++` o `javac`.
- **No se ejecuta ni se modifica nada.** El script solo se analiza o se compila. La excepción es Perl: `perl -c` ejecuta los bloques `BEGIN`, así que pide `--allow-perl-c`.
- **Opciones.** `--format` (text, concise, json, github), `--severity`, `--lang`, `--offline`, `--use-system`, `--project-config` y `--print-pins`; véase `bash scripter-lint.sh --help`.
- **Códigos de salida.** 0 limpio, 1 hallazgos, 2 uso o entrada incorrectos, 3 herramienta no disponible o con error.

Para ejecutar el mismo análisis en cada push, consulta [Integración en CI](docs/CI-INTEGRATION.md) (en inglés).

### Despliegue

**Instalar** convierte el script del editor en comandos para pegar en una terminal, o en un archivo instalador. La página no ejecuta nada: lee cualquier instalador antes de ejecutarlo.

- **Ámbito y ruta.** Usuario actual (`$HOME/.local/bin/<nombre>` por defecto) o todo el sistema (`/usr/local/bin/<nombre>`, con `sudo`); se puede escribir cualquier otra ruta.
- **Tarea programada.** Ninguna, **cron**, un **servicio systemd** o **Servicio + temporizador**. Para un solo usuario, el instalador intenta `loginctl enable-linger` e imprime el comando si no está permitido.
- **Scriptya.** **Guardar en la carpeta de scripts de Scriptya** guarda allí el script con su cabecera de metadatos (solo para el usuario actual). Scriptya no se modifica.
- **Seguro por construcción.** Comprueba antes la sintaxis donde puede, escribe cada archivo de forma atómica, conserva la versión anterior como `<archivo>.linuxmint-scripter.bak` y nunca ejecuta el script.
- **Desinstalador.** Quita solo lo que creó el instalador, preguntando antes (`--yes`, `--keep-script`, `--keep-dirs`); ejecutarlo dos veces es seguro.
- **Perfil genérico.** En **Otra / POSIX genérica**, si falta el programador de tareas el instalador se detiene antes de cambiar nada.

### Historial y proyectos

Tu trabajo se guarda en este navegador. Cada entrada es un script con sus versiones y su conversación; al abrir una se guarda el trabajo que tenías y el chat vuelve como estaba, con planes, análisis, diffs y tarjetas de puntuación.

- **Encontrar.** Las entradas se agrupan por fecha, la del editor lleva la marca **Abierto** y la búsqueda cubre títulos, scripts y conversaciones. Hasta 200 entradas; las más antiguas se descartan.
- **Versiones.** Cada pasada de revisión es una: **Cargar** la pone en el editor y **Diff** la compara con la última.
- **Proyectos.** Agrupan entradas bajo un nombre; el trabajo nuevo va al proyecto seleccionado.
- **Exportar e importar.** Un archivo `.json` con o sin las conversaciones, cifrado opcional con contraseña (AES-256-GCM, PBKDF2-SHA256, 600 000 iteraciones). También lleva las skills que subiste y tus plantillas rápidas. Importar fusiona: no se borra nada, una entrada solo se sustituye por una copia más reciente, y una skill o una plantilla cuyo nombre ya está en uso se queda como está.
- **Ejemplos.** [`assets/Example/`](assets/Example) trae las mismas 18 entradas en dos proyectos (Linux Mint 22.3 y Fedora), en [inglés](assets/Example/linuxmint-scripter-example-history.en.json) y en [español](assets/Example/linuxmint-scripter-example-history.es.json). Cubren HTML y nueve de los lenguajes de script (no Lua, C, C++ ni Java). Cárgalas con **Importar** en el Historial.

### Comandos rápidos

**Comandos** es un catálogo de comandos de terminal con buscador que no usa el modelo: **Copiar** lleva un comando al portapapeles y **Editor** lo añade a tu script con su descripción como comentario (úsalo con Bash). La pestaña Linux Mint tiene doce categorías, de APT y Flatpak a discos, usuarios y el escritorio Cinnamon; en la pestaña Linux el catálogo sigue a la distribución. Otros tres chips listan qué decir en lugar de comandos, cada fila con una frase de ejemplo, su herramienta y su clase: **Bitácora Dev** y **Scriptya** (una frase por cada cosa que el modelo puede hacer con ellas) y, el último, **Agente en el chat** (lo que puede hacer el modelo del chat). **Copiar** lleva la frase al portapapeles y **Al chat** la pone en la caja del mensaje sin enviarla; un grupo dice «enlace apagado», «Scriptya apagado» o «casilla apagada» cuando aún no puede surtir efecto.

## Agentes de IA y Bitácora Dev

Un **agente de IA** maneja LinuxMint Scripter como tú con el ratón y el teclado. Hay dos puertas, cada una con su tarjeta en Ajustes e independiente de la otra: un agente **externo** trabaja sobre la página desde fuera (un agente de navegador, una extensión, una prueba), y el **modelo del chat** pide al programa que actúe desde dentro de la conversación. La referencia completa (herramientas, respuestas, errores, permisos y protocolos) está en [docs/AGENT.md](docs/AGENT.md) (en inglés).

### Conectar Agente de IA

El interruptor **Conectar Agente de IA** de los Ajustes gobierna solo a los agentes externos. Viene activado, se aplica al momento y se recuerda. Apagado, toda llamada se rechaza con `PRECONDITION_INVALID`, salvo `app.describe` y `app.health`.

- **Las mismas herramientas, dos vías.** `window.LinuxScripterAgent` (anunciado con el evento `linuxscripter:agent-ready`) ofrece `describe()` y `call(name, args)`. Con **WebMCP** (`navigator.modelContext`) las mismas herramientas se registran con un guion bajo en lugar del punto (`script_get`).
- **Qué puede hacer.** Lo que hacen los controles: destino, lenguaje y esfuerzo, enviar o detener una petición, plantillas, leer y editar el script, escanear, revisar, analizar, guardar, y empezar, vaciar o exportar el chat; también el Historial y los proyectos, el diálogo Instalar, Scriptya, Comparar modelos, los Ajustes y, con el enlace activado, Bitácora Dev. Un script grande se puede leer y parchear por partes.
- **Lo que no puede hacer.** Nunca recibe tus claves de API, no abre ventanas ni pulsa botones de diálogo y no cambia los ajustes del agente en el chat.
- **Visible y comprobable.** La insignia **Agente activo** se muestra mientras trabaja y `app.events` conserva las últimas 50 llamadas. Cada llamada responde `{ok: true, data}` o `{ok: false, error}`, con un `code` estable, un mensaje en inglés y español y, cuando sirve, el paso siguiente (`next`). Lo que escribe un archivo o descarta trabajo va en dos llamadas: una `_preview` devuelve una huella y la acción solo se hace si sigue coincidiendo.

```js
const agent = window.LinuxScripterAgent;
await agent.call('target.set', { mode: 'linux', distro: 'fedora' });
await agent.call('effort.set', { level: 'high' });   // "high" es el nivel que se muestra como Extra
await agent.call('chat.send', { prompt: 'Haz una copia de /home en /mnt/backup cada noche con rsync' });
const script = await agent.call('script.get');        // { ok: true, data: ... }
```

Deja el interruptor activado solo mientras uses un agente de confianza, y lee, revisa y prueba lo que escriba antes de ejecutarlo.

### Agente en el chat

Con **Agente en el chat**, el modelo puede hacer lo que harías tú con los controles: escribes «guarda el script» o «cambia a Linux con Fedora y genera en Python» y él se lo pide al programa, que usa el mismo código que tus botones. Para ver todo lo que puede hacer, abre **Comandos** y pulsa su último chip, **Agente en el chat**.

Una tarjeta muestra cada acción con sus argumentos y su estado. Cuando el nivel pregunta antes, dice qué pasaría y ofrece **Permitir** y **Denegar** (**Escape** deniega). **Cuando el modelo pide una acción** (Ajustes) fija cuánto hace por su cuenta:

| Nivel | Se hace solo | Pregunta antes |
|---|---|---|
| **Apagado** | Nada | Nada: el modelo solo escribe texto |
| **Preguntar siempre** | Nada | Cada acción, incluso una lectura |
| **Inteligente** (por defecto) | Leer y editar, que puedes deshacer | Aplicar o sacar datos (guardar, exportar, importar, instalar, desplegar con Scriptya, comparar) y todo lo destructivo |
| **Automático** | Leer, editar y aplicar | Lo destructivo |

Destructivo es borrar entradas del historial o proyectos, restaurar valores por defecto, descartar trabajo sin guardar, **Nuevo chat**, **Limpiar todo** y cambiar la conexión o los prompts guardados. Pregunta en todos los niveles.

Siete casillas dicen qué partes puede usar. **Editor**, **Revisión del script**, **Chat y plantillas** e **Instalador** empiezan marcadas; **Historial y proyectos**, **Ajustes** y **Memoria**, sin marcar, porque exponen o cambian todo lo que guardaste. Nivel y casillas se aplican al instante.

- **Límites.** 4 acciones por respuesta, 4 rondas y 8 acciones por mensaje; **Detener** corta el bucle al instante. Cuando se acaban las rondas o las acciones, **Continuar** en el aviso ejecuta lo que quedó fuera con un límite nuevo.
- **Solo tuyo.** No puede leer ni poner claves de API, borrar datos locales, cambiar los ajustes de los agentes, ni enviar, reenviar, reintentar, editar, detener o reanudar una respuesta. Una llamada inválida o desfasada no cambia nada.
- **Datos, nunca órdenes.** El texto de adjuntos, scripts o resultados no puede disparar una acción. Aun así un modelo puede dejarse engañar y pedirla; por eso lo destructivo, y en **Preguntar siempre** o **Inteligente** también guardar y exportar, espera tu **Permitir**.

### Memoria de proyecto con Bitácora Dev

**Bitácora Dev** (*Dev Log* en inglés) es un programa independiente del mismo autor: un diario de proyecto local con una nota por versión, tareas pendientes y su propia API para agentes. El enlace es opcional y empieza desactivado; habla directamente con la pestaña de Bitácora Dev que abres, así que nada va por la red.

Un modelo lo olvida todo cuando termina un chat. Con el enlace, cada proyecto del Historial tiene el suyo en Bitácora Dev, y el trabajo se retoma donde se dejó:

- **Lee** la memoria al abrir el proyecto y ofrece **retomar**: versión, si el editor sigue coincidiendo con ella y tareas pendientes.
- **Guarda una nota** solo en un hito (guardado o desplegado, revisión terminada, decisión o marcha atrás), preguntando antes o por su cuenta, como elijas.
- **Refleja el plan agéntico** como tareas pendientes y cierra cada una al hacerse.
- El botón **Añadir a Bitácora Dev** del panel del plan escribe el plan que se ve como una nota, con sus pasos y la versión del script del editor.

Nada de esto pide herramientas al modelo. Con la casilla **Memoria** (chat) o **Conectar Agente de IA** (externo), un agente también puede leer, buscar y añadir notas y tareas; el programa las numera, evita duplicados y oculta las claves de API. Si la Bitácora Dev abierta tiene un modelo configurado, el del chat puede además preguntar a su asistente (`memory.ask`); ese asistente puede cambiar cosas en Bitácora Dev (y quitar una nota o un proyecto, preguntando antes), así que sigue tu elección sobre las notas. Las herramientas de memoria nunca borran nada ni cambian el enlace.

**Míralo funcionar.** La [demo con Bitácora Dev y Scriptya](assets/demo-DevLog-Scriptya.mp4) (1:58, sin voz, con respuestas del modelo guionadas) sigue un trabajo por toda la cadena: el agente retoma desde Bitácora Dev, escribe y analiza un script, anota la decisión y lo despliega con Scriptya, que lo instala y lo lanza.

**Skills listas para cargar.** [`extra-skills/Dev-Log.json`](extra-skills/Dev-Log.json) es una base de datos de Bitácora Dev con un proyecto `Skills`: `skill-god`, que escribe una skill para el script del editor, y `generate-skill`, un ejemplo de lo que produce; y seis plantillas para trabajar en un repositorio: `develop-feature`, `deliberate-design`, `test-and-debug`, `document-code`, `automate-workflow` y `mcp-build-review` ([detalle](docs/SKILLS.md#extra-skills)). Ábrela en Bitácora Dev, o sube los `.md` de [`extra-skills/`](extra-skills) con **Subir skill (.md)**.

## Ajustes y proveedores

**Ajustes** (barra superior) conecta un modelo y afina cómo responde. Los cambios se aplican con **Guardar ajustes**, salvo los interruptores de agentes, que se aplican al instante.

### Proveedores de modelos

El servidor debe ofrecer `/models` y `/chat/completions`, con una dirección que normalmente termina en `/v1`. **Comprobar conexión y modelos** prueba la dirección y la clave tal como están escritas, muestra la demora y lista los modelos.

- **Local, sin clave:** LM Studio (`http://localhost:1234/v1`, activa **Enable CORS**) y Ollama (`http://localhost:11434/v1`, permite la página con `OLLAMA_ORIGINS`).
- **Nube, con tu clave:** Anthropic (Claude, directo desde el navegador), OpenAI, OpenRouter, Hugging Face, Google (Gemini / Gemma), Groq, Mistral AI, xAI Grok, DeepSeek y Together AI (ID de modelo como `proveedor/modelo`).
- Cualquier otro servidor compatible con OpenAI, local o en la nube. Si la lista queda vacía, escribe el ID en el campo **modelo**. Un 402 o 429 pide mirar las cuotas del proveedor.

### Controles de la respuesta

- **Temperatura** y **Top P:** preajustes Preciso (0.2, el predeterminado y más repetible), Balanceado (0.7) y Creativo (1.0).
- **Tamaño del modelo** rellena límite de contexto, tokens de salida y pasadas de revisión: **Auto** (32768, 8192, 2), Pequeño (4 a 5B: 8192, 2048, 1), Mediano (7 a 14B: 32768, 8192, 2) y Grande (30B o más, o la nube: 65536, 16384, 2).
- **Máx. tokens de salida** (8192): súbelo si un script largo sale cortado.
- **Límite de contexto** (32768): unos 8k en modelos pequeños, 32k en la mayoría y 200k o más en Claude. El contador de la barra superior pasa a ámbar al 75 % y a rojo al 95 %. Si la conversación no cabe, se recortan de la petición (nunca del chat) los scripts antiguos y después los turnos antiguos; tu última petición queda entera y el chat lo avisa.
- **Pases de la revisión iterativa** (de 1 a 3): una corrección, una segunda opinión o la más minuciosa.

### Prompts, claves y datos locales

- El **Prompt del sistema** lleva los datos de tu destino y pide el script completo en un bloque. Las **Notas del entorno** acompañan cada petición: pega `lsb_release -a && uname -a` y cualquier detalle relevante.
- **Copia de seguridad.** **Guardar claves y configuración (.json)** y **Cargar claves y configuración (.json)** llevan tus proveedores, claves y ajustes guardados de un navegador a otro. El archivo tiene secretos: marca **Cifrar con contraseña** (8 caracteres o más; no se puede recuperar).
- **Restaurar por defecto** rellena el formulario y conserva tus notas, claves y el enlace con Bitácora Dev; nada cambia hasta **Guardar ajustes**.
- **Borrar datos locales** deja elegir qué olvidar: ajustes e idioma, Historial o claves de API.
- **L** cambia el idioma de la interfaz fuera de los campos de texto; un ajuste lo desactiva.

## Privacidad y seguridad

- **Todo se queda en tu navegador.** Las peticiones van directas a tu proveedor: sin servidor nuestro, sin analítica y sin cargar nada de internet. CodeMirror y las tipografías van incrustados y una Content-Security-Policy bloquea scripts, estilos, fuentes, imágenes, marcos y formularios externos.
- **Las claves de API viven solo en memoria.** Tras recargar, escríbelas de nuevo o carga una copia. Trátalas como contraseñas.
- **Archivos cifrados.** La copia de claves y la exportación del Historial admiten contraseña (AES-256-GCM, PBKDF2-SHA256, 600 000 iteraciones, Web Crypto del propio navegador). Sin ella, el archivo guarda sus secretos en claro: no lo compartas.
- **No se ejecuta nada.** Un script es solo texto hasta que lo ejecutas tú. Lee los instaladores y prueba antes en una máquina virtual o en una carpeta desechable. Los avisos de peligro son una ayuda heurística, no un veredicto.
- **Los agentes nunca reciben tus claves,** muestran una insignia mientras actúan y esperan tu **Permitir** antes de lo destructivo.
- **El análisis lee y nunca escribe,** y sus descargas se verifican antes de ejecutar nada.

Para informar de una vulnerabilidad, sigue [SECURITY.md](.github/SECURITY.md).

## Limitaciones conocidas

- **Los avisos son heurísticas,** basadas en patrones y no en un analizador: pueden dar falsas alarmas y pasar por alto problemas. Perl no tiene avisos de sintaxis.
- **El análisis necesita una terminal** y la herramienta de cada lenguaje; Perl pide `--allow-perl-c` y TypeScript, Node.js 22.13 o posterior.
- **La calidad la decide el modelo.** Revisa cada resultado, sobre todo si necesita privilegios de administrador.
- **Un solo archivo fuente por script:** sin proyectos Maven, Gradle, CMake ni Make.
- **Linux Mint 27 es una versión previa,** construida con anuncios previos a su salida.
- **No se pueden leer `.docx` ni `.odt`.** Guárdalos como `.txt` o `.md`.
- **Doce pestañas a la vez.**
- **Las claves no se guardan,** a propósito.
- **Bitácora Dev necesita su pestaña** abierta en el mismo navegador.

## Tests

El repositorio tiene un conjunto de tests sin dependencias (Node.js y Python 3): tests de JavaScript y comprobaciones de integridad, seguridad, calidad, i18n, estética, instaladores de shell atómicos, workflows, paridad de agentes y el ejecutor del análisis. Los tests de interfaz de `tests/test_ui_jsdom.js` necesitan [jsdom](https://github.com/jsdom/jsdom) 31, así que `run-tests.sh` no los incluye.

```bash
bash tests/run-tests.sh
```

Con [ShellCheck](https://www.shellcheck.net/), [Ruff](https://docs.astral.sh/ruff/) y [actionlint](https://github.com/rhysd/actionlint) instalados, `REQUIRE_SHELLCHECK=1 REQUIRE_RUFF=1 REQUIRE_ACTIONLINT=1 REQUIRE_INTERPRETERS=1 bash tests/run-tests.sh` ejecuta lo mismo que la CI, con Node.js, Go, PHP, Ruby, Rust y Perl obligatorios. `REQUIRE_EXTRA_INTERPRETERS=1` exige además las herramientas de Lua, C, C++ y Java (solo local). `python3 tests/aesthetic_score.py` imprime la puntuación del diseño, [`tests/README.md`](tests/README.md) explica cada suite y [`quality.yml`](.github/workflows/quality.yml) las ejecuta en Node 22, 24 y 26 con herramientas fijadas y verificadas.

## Contribuir

Las incidencias y las pull requests son bienvenidas. Usa las plantillas, abre una incidencia antes de un cambio grande y ejecuta `bash tests/run-tests.sh` antes de enviar nada. Consulta [CONTRIBUTING.md](.github/CONTRIBUTING.md) y el [Código de Conducta](.github/CODE_OF_CONDUCT.md). Referencias técnicas (en inglés): [integración en CI](docs/CI-INTEGRATION.md) e [interfaz para agentes](docs/AGENT.md).

## Licencia

Software libre bajo la **Licencia Pública General de GNU v3.0 (GPLv3)**: consulta [`LICENSE.txt`](LICENSE.txt).

---

Hecho por **[Filonux](https://github.com/filonux)**.
