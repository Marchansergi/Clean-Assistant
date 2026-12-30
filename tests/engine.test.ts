import assert from 'node:assert/strict';
import { test } from 'node:test';
import { asUrl, leadingApp, matchApp, parseIntent } from '../src/main/engine/intents';
import { clickPoint, fieldFor, findByName, similarNames, type UiElement } from '../src/main/engine/match';
import { formatObservation, tidy } from '../src/main/engine/observe';
import { PartialSteps } from '../src/main/engine/partial';
import { redact, similarity } from '../src/main/engine/recipes';
import { describeStep, enterSends, isSensitive, parseStep } from '../src/main/engine/steps';
import { keyToken, splitCombo } from '../src/main/native/keys';

const el = (name: string, role = 'button', x = 10, y = 10, extra: Partial<UiElement> = {}): UiElement => ({ name, role, x, y, w: 80, h: 24, flags: '', value: '', ...extra });

test('pasos: destinos por referencia, nombre y coordenadas', () => {
  assert.deepEqual(parseStep('click #12'), { op: 'click', target: { by: 'ref', n: 12 }, button: 'left', count: 1, mods: [] });
  assert.deepEqual(parseStep('click "Buscar"'), { op: 'click', target: { by: 'name', text: 'Buscar', nth: 1 }, button: 'left', count: 1, mods: [] });
  assert.deepEqual(parseStep('click "Reproducir" 2').op === 'click' && (parseStep('click "Reproducir" 2') as any).target, { by: 'name', text: 'Reproducir', nth: 2 });
  assert.deepEqual((parseStep('doubleclick 640, 360') as any).target, { by: 'xy', x: 640, y: 360 });
  assert.equal((parseStep('ctrl+click #3') as any).mods[0], 'ctrl');
  assert.deepEqual((parseStep('click Iniciar sesión') as any).target, { by: 'name', text: 'Iniciar sesión', nth: 1 });
  assert.deepEqual((parseStep('click 3 resultados') as any).target, { by: 'name', text: '3 resultados', nth: 1 });
  assert.deepEqual((parseStep('rightclick "a \\"b\\" c"') as any).target.text, 'a "b" c');
});

test('pasos: texto literal, Enter final y signos', () => {
  assert.deepEqual(parseStep('type lofi beats\n'), { op: 'type', text: 'lofi beats\n' });
  assert.deepEqual(parseStep('fill "Buscar" = a = b\n'), { op: 'fill', target: { by: 'name', text: 'Buscar', nth: 1 }, text: 'a = b\n' });
  assert.deepEqual(parseStep('fill #4 = hola'), { op: 'fill', target: { by: 'ref', n: 4 }, text: 'hola' });
  assert.deepEqual(parseStep('fill 10,20 = '), { op: 'fill', target: { by: 'xy', x: 10, y: 20 }, text: '' });
});

test('pasos: teclas, scroll, esperas y arrastrar', () => {
  assert.deepEqual(parseStep('key ctrl+shift+t'), { op: 'key', keys: ['ctrl', 'shift', 't'], repeat: 1 });
  assert.deepEqual(parseStep('key down x3'), { op: 'key', keys: ['down'], repeat: 3 });
  assert.deepEqual(parseStep('key tab 4'), { op: 'key', keys: ['tab'], repeat: 4 });
  assert.deepEqual(parseStep('scroll down'), { op: 'scroll', dir: 'down', amount: 5, target: undefined });
  assert.deepEqual((parseStep('scroll up 3 at #2') as any).target, { by: 'ref', n: 2 });
  assert.deepEqual(parseStep('wait 1.5'), { op: 'wait', seconds: 1.5 });
  assert.deepEqual(parseStep('wait "Listo"'), { op: 'wait', name: 'Listo' });
  assert.deepEqual(parseStep('drag 1,2 > 3,4'), { op: 'drag', from: { by: 'xy', x: 1, y: 2 }, to: { by: 'xy', x: 3, y: 4 } });
  assert.deepEqual(parseStep('see text'), { op: 'read' });
  assert.throws(() => parseStep('explota todo'), /no conozco el paso/);
  assert.throws(() => parseStep('fill "x" hola'), /necesita "="/);
  assert.equal(describeStep(parseStep('open https://www.youtube.com')).label, 'Abriendo youtube.com');
});

test('teclas: combinaciones y códigos', () => {
  assert.deepEqual(splitCombo('ctrl++'), ['ctrl', '+']);
  assert.deepEqual(splitCombo('+'), ['+']);
  assert.equal(keyToken('Enter'), '13');
  assert.equal(keyToken('f5'), String(0x74));
  assert.equal(keyToken('ñ'), 'c:ñ');
  assert.throws(() => keyToken('constructor'));
});

test('plan a medio escribir: entrega cada paso en cuanto se cierra, partido por donde sea', () => {
  const json = '{"steps": ["open spotify", "click \\"Buscar\\"", "type ca\\u00f1a, [x]\\n"], "see":"auto"}';
  for (let size = 1; size < 12; size++) {
    const p = new PartialSteps();
    const got: string[] = [];
    for (let i = 0; i < json.length; i += size) got.push(...p.push(json.slice(i, i + size)));
    assert.deepEqual(got, ['open spotify', 'click "Buscar"', 'type caña, [x]\n'], `trozos de ${size}`);
  }
  const q = new PartialSteps();
  assert.deepEqual(q.push('{"see":"image","steps":["a"'), ['a']);
  assert.deepEqual(q.push(',"b'), []);
  assert.deepEqual(q.push('"]}'), ['b']);
});

test('búsqueda por nombre: tildes, parciales, campos y duplicados', () => {
  const els = [el('Búsqueda avanzada', 'link'), el('Buscar', 'edit', 200, 10), el('Buscar', 'button', 400, 10), el('Buscar', 'text', 402, 12), el('Reproducir Lofi Beats', 'button', 10, 300)];
  assert.equal(findByName(els, 'buscar', 'edit')[0].role, 'edit');
  assert.equal(findByName(els, 'BUSCAR').length, 2);
  assert.equal(findByName(els, 'reproducir')[0].name, 'Reproducir Lofi Beats');
  assert.equal(findByName(els, 'busqueda')[0].name, 'Búsqueda avanzada');
  assert.equal(findByName(els, 'Comprar').length, 0);
  // "el segundo Reproducir" cuando solo uno se llama exactamente así
  const player = [el('Reproducir Lofi Beats', 'button', 900, 100), el('Reproducir Lofi Girl', 'button', 900, 160), el('Reproducir', 'button', 200, 700)];
  assert.equal(findByName(player, 'Reproducir')[0].y, 700);
  assert.equal(findByName(player, 'Reproducir', undefined, 2)[1].name, 'Reproducir Lofi Beats');
  assert.deepEqual(similarNames(els, 'Buscador'), ['Buscar']);
  assert.equal(findByName([el('Guardar', 'button', 0, 0, { flags: 'd' }), el('Guardar', 'button', 300, 0)], 'guardar')[0].x, 300);
});

test('etiqueta suelta: encuentra su campo, debajo o a la derecha', () => {
  const label = el('Nombre', 'text', 100, 100, { h: 20 });
  const below = el('', 'edit', 100, 124, { w: 300 });
  const right = el('', 'edit', 200, 98, { w: 300 });
  const far = el('', 'edit', 100, 400, { w: 300 });
  assert.equal(fieldFor(label, [far, below]), below);
  assert.equal(fieldFor(label, [far, right]), right);
  assert.equal(fieldFor(label, [far, el('Nombre', 'button', 100, 124)]), null);
});

test('pulsa la parte de un control que no tape un aviso', () => {
  const field = el('Nombre', 'edit', 100, 100, { w: 400, h: 30 });
  assert.deepEqual(clickPoint(field, []), { x: 300, y: 115 });
  assert.deepEqual(clickPoint(field, [{ x: 250, y: 50, w: 400, h: 200 }]), { x: 148, y: 115 });
  assert.equal(clickPoint(field, [{ x: 0, y: 0, w: 900, h: 900 }]), null);
  // lo que está dentro del propio aviso no lo tapa el aviso
  assert.deepEqual(clickPoint({ ...field, pop: 1 }, [{ x: 0, y: 0, w: 900, h: 900 }]), { x: 300, y: 115 });
});

test('observación: numerada, corta y sin repetir', () => {
  const t = tidy([el('Inicio'), el('Inicio'), el('Inicio', 'text'), el('', 'button'), el('', 'edit', 50, 90), el('Suena: Lofi', 'text')]);
  assert.equal(t.controls.length, 2);
  assert.deepEqual(t.texts, ['Suena: Lofi']);
  const o = formatObservation({ win: { h: 1, title: 'Spotify', exe: 'Spotify.exe', cls: '', x: 0, y: 0, w: 1, ht: 1, min: false, fg: true }, others: [], controls: t.controls, texts: t.texts, screen: 1, screens: 1, maxControls: 10, maxTexts: 5, toModel: (x, y) => ({ x: x / 2, y: y / 2 }) });
  assert.match(o, /^Ventana: "Spotify" \(Spotify\)\n#1 botón "Inicio" @25,11\n#2 campo @45,51\nTexto: Suena: Lofi$/);
});

test('acciones sensibles', () => {
  for (const s of ['Pagar ahora', 'Comprar', 'Eliminar', 'Delete', 'Enviar', 'Place order', 'Publicar', 'Vaciar la papelera', 'Desinstalar', 'Confirmar reserva', 'Confirm booking']) assert.ok(isSensitive(s), s);
  for (const s of ['Format', 'Formato', 'Reservar', 'Buscar', 'Papelera', 'Enviar un comentario sobre esta página', 'Pagina siguiente', 'Reproducir', 'Aceptar', 'Compartir', 'Enviados', 'Pago y envío: más información sobre los métodos disponibles en nuestra tienda online y sus condiciones']) assert.ok(!isSensitive(s), s);
});

test('Enter en un chat cuenta como enviar', () => {
  assert.ok(enterSends('WhatsApp', 'WhatsApp.exe', 'Escribe un mensaje'));
  assert.ok(enterSends('general | Discord', 'Discord.exe', ''));
  assert.ok(enterSends('(3) WhatsApp - Google Chrome', 'chrome.exe', 'Escribe un mensaje a Marta'));
  assert.ok(!enterSends('WhatsApp', 'WhatsApp.exe', 'Buscar un chat o iniciar uno nuevo'));
  assert.ok(!enterSends('Google - Google Chrome', 'chrome.exe', 'Buscar'));
  assert.ok(!enterSends('Documento1 - Word', 'WINWORD.EXE', ''));
});

const apps = ['Spotify', 'Google Chrome', 'Calculator', 'Visual Studio Code', 'Visual Studio Installer', 'Discord', 'Word', 'WordPad', 'Steam', 'Notepad'].map((name) => ({ name, id: `id:${name}` }));

test('vía rápida: abre apps, webs y búsquedas', () => {
  const app = (t: string) => { const i = parseIntent(t, apps); return i?.kind === 'app' ? i.app.name : null; };
  assert.equal(app('Abre Spotify'), 'Spotify');
  assert.equal(app('oye Clau, ábreme el Chrome por favor'), 'Google Chrome');
  assert.equal(app('abre la calculadora'), 'Calculator');
  assert.equal(app('obre el discord'), 'Discord');
  assert.equal(app('abre word'), 'Word');
  assert.equal(app('abre visual studio'), 'Visual Studio Code');
  assert.deepEqual(parseIntent('abre youtube', apps), { kind: 'url', url: 'https://www.youtube.com', label: 'Youtube' });
  assert.equal((parseIntent('ve a github.com', apps) as any).url, 'https://github.com');
  assert.equal((parseIntent('Busca Gatos Ñoños en YouTube', apps) as any).url, 'https://www.youtube.com/results?search_query=Gatos%20%C3%91o%C3%B1os');
  assert.equal(asUrl('hola mundo'), null);
});

test('vía rápida: música y volumen', () => {
  const k = (t: string) => { const i = parseIntent(t, apps); return i?.kind === 'keys' ? `${i.keys.join('+')}x${i.repeat}` : null; };
  assert.equal(k('pausa la música'), 'playpausex1');
  assert.equal(k('siguiente canción'), 'medianextx1');
  assert.equal(k('pasa a la siguiente'), 'medianextx1');
  assert.equal(k('sube el volumen'), 'volumeupx5');
  assert.equal(k('baja un poco el volumen'), 'volumedownx3');
  assert.equal(k('sube el volumen a tope'), 'volumeupx50');
  assert.equal(k('minimiza todo'), 'win+dx1');
});

test('vía rápida: ante la duda, que decida el modelo', () => {
  for (const t of ['Abre Spotify y pon una canción que me guste', 'pon lofi', 'busca noticias y dime los titulares en google', 'abre el correo de Marta', 'para', 'busca un hotel barato', 'siguiente paso del trabajo', 'abre youtube y busca gatos', '']) {
    assert.equal(parseIntent(t, apps), null, t);
  }
  assert.equal(leadingApp('Abre Spotify y pon una canción que me guste', apps)?.name, 'Spotify');
  assert.equal(leadingApp('pon lofi en spotify', apps)?.name, 'Spotify');
  assert.equal(leadingApp('dime qué tiempo hace', apps), null);
  assert.equal(matchApp('blender', apps), null);
});

test('recetas: parecido y sin guardar lo que se escribe', () => {
  assert.ok(similarity('abre spotify y pon lofi', 'pon lofi en spotify') > 0.6);
  assert.ok(similarity('abre spotify y pon lofi', 'busca vuelos a roma') < 0.2);
  assert.deepEqual(redact(['open whatsapp', 'type hola Marta, mi pin es 1234\n', 'fill "Buscar" = Marta\n', 'click #4', 'wait 1', 'click "Enviar"']), ['open whatsapp', 'type …\n', 'fill "Buscar" = …\n', 'click "Enviar"']);
});
