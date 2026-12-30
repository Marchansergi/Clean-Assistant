# Clean Assistant

Un **notch** arriba en el centro de tu pantalla de Windows donde le pides cosas a **Clau** (Claude) o a **Chati** (ChatGPT), y lo hacen en tu ordenador con su propio cursor mientras miras.

> «Abre Spotify y pon algo tranquilo» · «Dime los titulares de hoy» · «Reserva mesa para 4 el viernes»

<p>
  <img src="docs/img/trabajando.png" width="420" alt="El notch mientras trabaja">
  <img src="docs/img/resultado.png" width="420" alt="El resultado en el notch">
</p>
<p>
  <img src="docs/img/abierto.png" width="280" alt="Notch abierto">
  <img src="docs/img/tareas.png" width="280" alt="Tareas con sus pasos">
  <img src="docs/img/modelos.png" width="280" alt="Selector de modelos">
</p>

## Por qué es rápido

La versión 0.5 hacía lo que casi todos los agentes: captura de pantalla → preguntar a la IA → un clic → otra captura. La 1.0 cambia el método:

- **Un plan, no un clic.** El modelo manda de golpe todos los pasos que prevé, y se ejecutan **mientras aún los está escribiendo**.
- **Lee los controles, no la imagen.** Con UI Automation de Windows sabe qué botones y campos hay (unas decenas de milisegundos) en vez de analizar capturas. La captura queda para las apps que no exponen sus controles.
- **Sin esperas fijas.** Cada paso sigue en cuanto aparece lo que busca y la pantalla se queda quieta.
- **La sesión ya está lista.** Claude Code se prepara al acercar el ratón al notch, con unas instrucciones de unos 2.000 tokens en lugar de los 27.000 que trae de serie para programar.
- **Lo sencillo no pasa por la IA.** «Abre Discord», «siguiente canción» o «busca gatos en YouTube» se hacen al instante.
- **Aprende.** Guarda los pasos que funcionaron y la próxima vez va directo.

Medido en desarrollo con una página que imita a Spotify, con tu misma vía (suscripción, Haiku 5.5): «abre Spotify y pon lofi» tarda **entre 3 y 5 s** la primera vez y unos **2,5 s** cuando ya la ha aprendido. Rellenar y enviar un formulario de cinco campos, entre 6 y 9 s. En tu PC dependerá de tu conexión, de lo que tarde cada programa en abrirse y de lo bien que exponga sus controles.

## Elegir modelo

El selector enseña **los modelos que tu suscripción ofrece de verdad** (se los pregunta a Claude Code), también los de generaciones anteriores, y cuánto llevas gastado del límite.

| | Para qué |
|---|---|
| **Haiku 5.5** | El día a día. El más rápido y el que menos límite gasta. |
| **Sonnet 5.6** | Tareas con más pasos. |
| **Opus 5.6** | Lo difícil. |
| **Fable 5.2** | El más potente. Avisa antes de elegirlo, porque puede cobrarse con créditos de uso aparte de la suscripción. |

Y tres ritmos: **Rápido**, **Equilibrado** y **Preciso**.

## Conectar tu cuenta

| Cerebro | Qué necesitas |
|---|---|
| **Claude, con tu suscripción** (recomendado) | [Claude Code](https://code.claude.com/docs/en/setup) instalado y tu cuenta Pro o Max. Sin clave de API: la app te lleva a iniciar sesión. |
| **Claude, con clave de API** | Una clave de [platform.claude.com](https://platform.claude.com/settings/keys). Pago por uso. |
| **ChatGPT, con clave de API** | Una clave de [platform.openai.com](https://platform.openai.com/api-keys). Pago por uso. |
| **ChatGPT, con tu suscripción** | [Codex CLI](https://github.com/openai/codex) con la sesión iniciada. Experimental y bastante más lento: arranca un proceso nuevo en cada tarea. |

Las claves se guardan cifradas con DPAPI, ligadas a tu usuario de Windows.

## Uso

| | |
|---|---|
| Abrir | **Ctrl+Mayús+Espacio**, o clic en el notch |
| Hablar | **Ctrl+Alt+Espacio**, o el micro. Al callarte, se pone a ello |
| Parar | **Esc dos veces**, **Ctrl+Alt+Q** o el botón rojo |
| Repetir | **↑** para tus peticiones anteriores; la estrella guarda favoritas |
| Cambiar de agente | **Ctrl+1**, **Ctrl+2**… |

Todos los atajos globales se cambian en Ajustes. También puedes esconder el notch cuando no se usa, elegir el ritmo del cursor (turbo, normal o cine) y crear tus propios agentes con su nombre, color, voz y personalidad.

## Voz

Todo en tu PC y gratis: [Piper](https://github.com/rhasspy/piper) para que te hablen y [whisper.cpp](https://github.com/ggml-org/whisper.cpp) para entenderte. Se descargan una vez desde *Ajustes → Voz* y se comprueban con SHA-256. Si prefieres voces de [ElevenLabs](https://elevenlabs.io), guarda tu clave en *Cuentas*; es de pago y el texto de las respuestas se envía a su servicio.

## Seguridad: léelo

Darle a una IA tu ratón y tu teclado tiene riesgos reales. Lo que hace la app, con independencia de lo que decida el modelo:

- **Pregunta antes de lo delicado.** Al ir a pulsar un botón de pagar, borrar, enviar o publicar, o Enter en un chat, se para y te pide permiso. Reconoce esos botones **por su nombre**: uno con un nombre raro, un icono sin texto o un idioma que no sea español, catalán o inglés se le puede escapar. En *Ajustes → Permisos* puedes pedir que pregunte siempre.
- **No escribe en campos de contraseña.**
- **No escribe a ciegas:** si el campo no coge el foco, no teclea nada y lo dice.

Y lo que no puede garantizar:

- **Se puede equivocar.** Revisa lo importante.
- **Una web o un correo puede intentar engañarlo** con texto escrito para él. Tiene orden de tratar lo que lee como datos, pero eso no es infalible.
- **Lo que hay en pantalla se envía** al proveedor del agente (Anthropic u OpenAI): el texto de las ventanas y, a veces, capturas.
- Tus peticiones recientes y los pasos aprendidos se guardan sin cifrar en tu carpeta de usuario. Se borran desde Ajustes.

## Instalación

Descarga `Clean-Assistant-Setup-x.y.z.exe` y ábrelo. No está firmado con un certificado de pago, así que Windows dirá «Windows protegió su PC»: pulsa **Más información → Ejecutar de todas formas**.

Para generarlo en GitHub: **Actions → Instalador de Windows → Run workflow**. Marca «Publicar como release» si quieres un enlace de descarga fijo.

## Limitaciones

- Solo Windows 10 (2004 o posterior) y 11.
- Un agente a la vez: hay un solo ratón y un solo teclado.
- No puede usar ventanas abiertas como administrador, los avisos de UAC ni la pantalla de bloqueo.
- Los juegos y algunas apps dibujan su propia interfaz sin exponer controles. Ahí trabaja con capturas y es más lento.
- El notch y el cursor no salen en tus capturas ni grabaciones de pantalla (se puede cambiar en Ajustes).

## Desarrollo

Hace falta Windows y [Node.js 22](https://nodejs.org).

```bash
npm install
```

```bash
npm start
```

```bash
npm run dist
```

`npm test` pasa las pruebas unitarias. El flujo **Probar en Windows** compila el ayudante nativo, lo prueba con el Bloc de notas y Edge, y maneja la app completa con un Claude simulado.

```
native/Helper.cs        Ratón, teclado, ventanas, controles y capturas (C#, sin dependencias)
src/main/
  desktop.ts            Ejecuta los planes: esperas, permisos, cursor y observación
  engine/               Mini-lenguaje de pasos, búsqueda por nombre, vía rápida y memoria
  agents/               Claude (sesión y API), OpenAI, Codex
  notch.ts              La ventana del notch
src/renderer/widget/    Interfaz del notch
src/renderer/overlay/   Cursor del agente y teclado en pantalla
scripts/dev/            Banco de pruebas para Linux (solo desarrollo)
```

Las mascotas son diseños propios inspirados en los logos, no los logos oficiales.
