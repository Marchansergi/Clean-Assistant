#!/usr/bin/python3.12
"""Ayudante equivalente a native/Helper.cs para probar la app en Linux (X11). SOLO DESARROLLO: no se distribuye.

Usa XTest para el ratón y el teclado, AT-SPI (accesibilidad) para leer los controles y PIL para las capturas.
Apps simuladas: CLEAN_ASSISTANT_DEV_APPS='{"Spotify": "orden para abrirlo"}'.
"""
import base64, io, json, os, subprocess, sys, threading, time
import pyatspi
from PIL import Image, ImageGrab
from Xlib import X, XK, display
from Xlib.ext import shape, xtest
from Xlib.protocol import event

d = display.Display()
root = d.screen().root
lock = threading.Lock()
SKIP = set()
VK = {8: 'BackSpace', 9: 'Tab', 13: 'Return', 16: 'Shift_L', 17: 'Control_L', 18: 'Alt_L', 27: 'Escape', 32: 'space', 33: 'Prior', 34: 'Next', 35: 'End', 36: 'Home',
      37: 'Left', 38: 'Up', 39: 'Right', 40: 'Down', 45: 'Insert', 46: 'Delete', 0x5b: 'Super_L', 0xbb: 'plus', 0xbd: 'minus', 0xbc: 'comma', 0xbe: 'period'}
BTN = {'left': 1, 'middle': 2, 'right': 3}
ROLES = {'push button': 'button', 'button': 'button', 'toggle button': 'button', 'link': 'link', 'entry': 'edit', 'text': 'edit', 'password text': 'edit', 'combo box': 'combo',
         'check box': 'check', 'radio button': 'radio', 'menu item': 'menu', 'page tab': 'tab', 'list item': 'item', 'table row': 'row', 'slider': 'slider',
         'static': 'text', 'label': 'text', 'heading': 'text', 'document web': 'document'}


def out(o):
    with lock:
        sys.stdout.write(json.dumps(o, ensure_ascii=False) + '\n')
        sys.stdout.flush()


def keysym(tok):
    if tok.startswith('c:'):
        return ord(tok[2]) if ord(tok[2]) < 256 else 0x1000000 + ord(tok[2])
    n = int(tok)
    if n in VK:
        return XK.string_to_keysym(VK[n])
    if 0x70 <= n <= 0x87:
        return XK.string_to_keysym('F%d' % (n - 0x6f))
    return ord(chr(n).lower())


def key(tok, down):
    xtest.fake_input(d, X.KeyPress if down else X.KeyRelease, d.keysym_to_keycode(keysym(tok)))
    d.sync()


def button(b, down):
    xtest.fake_input(d, X.ButtonPress if down else X.ButtonRelease, b)
    d.sync()


def pos():
    p = root.query_pointer()
    return [p.root_x, p.root_y]


def move(x, y):
    xtest.fake_input(d, X.MotionNotify, x=x, y=y)
    d.sync()


def atom(n):
    return d.intern_atom(n)


def prop(w, name):
    try:
        p = w.get_full_property(atom(name), X.AnyPropertyType)
        return p.value if p else None
    except Exception:
        return None


def program(pid):
    try:
        return os.path.basename(os.readlink('/proc/%d/exe' % pid)) + '.exe'
    except OSError:
        return ''


def windows():
    ids = prop(root, '_NET_CLIENT_LIST_STACKING')
    act = prop(root, '_NET_ACTIVE_WINDOW')
    res = []
    for wid in reversed(list(ids if ids is not None else [])):
        w = d.create_resource_object('window', wid)
        try:
            pid = prop(w, '_NET_WM_PID')
            pid = pid[0] if pid is not None and len(pid) else 0
            if pid in SKIP:
                continue
            title = prop(w, '_NET_WM_NAME')
            title = title.decode() if isinstance(title, bytes) else (w.get_wm_name() or '')
            g = w.get_geometry()
            t = w.translate_coords(root, 0, 0)
            cls = w.get_wm_class() or ('', '')
            res.append(dict(h=int(wid), pid=int(pid), title=title, exe=program(pid) or cls[1] + '.exe', cls=cls[0], x=-t.x, y=-t.y, w=g.width, ht=g.height, min=False, fg=act is not None and len(act) > 0 and act[0] == wid))
        except Exception:
            pass
    return res


def active():
    ws = windows()
    return next((w for w in ws if w['fg']), ws[0] if ws else None)


def focus(h):
    w = d.create_resource_object('window', h)
    ev = event.ClientMessage(window=w, client_type=atom('_NET_ACTIVE_WINDOW'), data=(32, [2, X.CurrentTime, 0, 0, 0]))
    root.send_event(ev, event_mask=X.SubstructureRedirectMask | X.SubstructureNotifyMask)
    d.sync()
    time.sleep(0.05)
    return True


def walk(acc, res, clip, text, deadline, limit, inside=False):
    if len(res) >= limit or time.time() > deadline:
        return
    try:
        role = acc.getRoleName()
        st = acc.getState()
        if not st.contains(pyatspi.STATE_SHOWING) and role != 'application':
            return
        r = ROLES.get(role)
        named = inside
        if r and (text or r != 'text'):
            e = acc.queryComponent().getExtents(pyatspi.DESKTOP_COORDS)
            x1, y1 = max(e.x, clip[0]), max(e.y, clip[1])
            x2, y2 = min(e.x + e.width, clip[2]), min(e.y + e.height, clip[3])
            if x2 - x1 >= 3 and y2 - y1 >= 3:
                name = ' '.join((acc.name or '').split())[:120]
                val = ''
                pwd = role == 'password text'
                if r == 'edit':
                    try:
                        val = acc.queryText().getText(0, 100)
                    except Exception:
                        val = ''
                f = ('' if st.contains(pyatspi.STATE_ENABLED) or st.contains(pyatspi.STATE_SENSITIVE) else 'd') + ('p' if pwd else '') + ('f' if st.contains(pyatspi.STATE_FOCUSED) else '')
                f += ('c' if st.contains(pyatspi.STATE_CHECKED) else '') + ('s' if st.contains(pyatspi.STATE_SELECTED) else '')
                res.append([name, r, x1, y1, x2 - x1, y2 - y1, f, '' if pwd else val])
                if r in ('button', 'link', 'menu', 'tab') and name:
                    named = True
        for i in range(acc.childCount):
            c = acc.getChildAtIndex(i)
            if c is not None:
                walk(c, res, clip, text and not named, deadline, limit, named)
    except Exception:
        return


def ui(h, text, limit, timeout):
    t0 = time.time()
    ws = windows()
    win = next((w for w in ws if w['h'] == h), None) or active()
    res = []
    late = False
    if win:
        clip = (win['x'], win['y'], win['x'] + win['w'], win['y'] + win['ht'])
        desk = pyatspi.Registry.getDesktop(0)
        for i in range(desk.childCount):
            app = desk.getChildAtIndex(i)
            try:
                if app is None or (win['pid'] and app.get_process_id() != win['pid']):
                    continue
                for j in range(app.childCount):
                    fr = app.getChildAtIndex(j)
                    if fr is not None and (app.childCount == 1 or (fr.name or '')[:20] == win['title'][:20]):
                        walk(fr, res, clip, text, t0 + timeout / 1000, limit * 3)
            except Exception:
                pass
        late = time.time() > t0 + timeout / 1000
    return dict(win=win, els=res, late=late, ms=int((time.time() - t0) * 1000))


def at(x, y):
    best = None
    for e in ui(0, False, 200, 600)['els']:
        if e[2] <= x <= e[2] + e[4] and e[3] <= y <= e[3] + e[5] and (best is None or e[4] * e[5] <= best[4] * best[5]):
            best = e
    return dict(name=best[0], role=best[1], password='p' in best[6]) if best else None


def grab(q):
    return ImageGrab.grab(bbox=(q['x'], q['y'], q['x'] + q['w'], q['y'] + q['h']), xdisplay=os.environ.get('DISPLAY')).convert('RGB')


def thumb(q):
    im = grab(q).resize((128, 72)).convert('L')
    for m in q.get('masks', []):
        im.paste(0, (int((m[0] - q['x']) * 128 / q['w']), int((m[1] - q['y']) * 72 / q['h']), int((m[0] + m[2] - q['x']) * 128 / q['w']) + 1, int((m[1] + m[3] - q['y']) * 72 / q['h']) + 1))
    return im.tobytes()


def settle(q):
    t0 = time.time()
    ms = lambda: (time.time() - t0) * 1000
    prev, changed, last = thumb(q), False, 0
    while ms() < q['max']:
        time.sleep(0.016)
        cur = thumb(q)
        if sum(1 for a, b in zip(prev, cur) if abs(a - b) > 14) > 30:
            changed, last = True, ms()
        prev = cur
        if (not changed and ms() >= q['begin']) or (changed and ms() - last >= q['quiet']):
            break
    return dict(ms=int(ms()), changed=changed)


def pierce(on):
    """Openbox mete el notch en un marco que se traga los clics aunque la ventana sea atravesable (en Windows no
    hay marco). Mientras el agente pulsa, se vacía la zona sensible de los marcos de nuestras ventanas."""
    for wid in list(prop(root, '_NET_CLIENT_LIST') or []):
        w = d.create_resource_object('window', wid)
        pid = prop(w, '_NET_WM_PID')
        if pid is None or pid[0] not in SKIP:
            continue
        f = w.query_tree().parent
        if f != root:
            if on: f.shape_rectangles(shape.SO.Set, shape.SK.Input, 0, 0, 0, [])
            else: f.shape_mask(shape.SO.Set, shape.SK.Input, 0, 0, X.NONE)
    d.sync()


def handle(q):
    if q['op'] in ('click', 'wheel') and SKIP:
        pierce(True)
        try:
            return run(q)
        finally:
            pierce(False)
    return run(q)


def run(q):
    op = q['op']
    if op == 'hello':
        SKIP.update(q.get('skip', []))
        return dict(os='linux-dev')
    if op == 'pos': return pos()
    if op == 'move': return move(q['x'], q['y'])
    if op == 'down': return button(BTN[q['button']], True)
    if op == 'up': return button(BTN[q['button']], False)
    if op == 'click':
        old = pos()
        move(q['x'], q['y'])
        time.sleep(q.get('dwell', 30) / 1000)
        for m in q['mods']: key(m, True)
        for i in range(q['count']):
            button(BTN[q['button']], True); time.sleep(0.012); button(BTN[q['button']], False); time.sleep(0.03)
        for m in q['mods']: key(m, False)
        if q.get('restore'):
            time.sleep(0.02); move(*old)
        return None
    if op == 'wheel':
        b = (6 if q['clicks'] < 0 else 7) if q.get('h') else (4 if q['clicks'] > 0 else 5)
        for _ in range(abs(q['clicks'])): button(b, True); button(b, False)
        return None
    if op == 'keydown': return [key(k, True) for k in q['keys']] and None
    if op == 'keyup': return [key(k, False) for k in reversed(q['keys'])] and None
    if op == 'combo':
        for _ in range(q.get('repeat', 1)):
            for k in q['keys']: key(k, True)
            for k in reversed(q['keys']): key(k, False)
        return None
    if op == 'type':
        for i, part in enumerate(q['text'].split('\n')):
            if i: key('13', True); key('13', False)
            if part: subprocess.run(['xdotool', 'type', '--delay', '2', '--', part], check=True)
        return None
    if op == 'release': return None
    if op == 'shot':
        im = grab(q)
        if im.size != (q['ow'], q['oh']): im = im.resize((q['ow'], q['oh']), Image.BILINEAR)
        b = io.BytesIO(); im.save(b, 'JPEG', quality=q['q'])
        return base64.b64encode(b.getvalue()).decode()
    if op == 'settle': return settle(q)
    if op == 'windows': return windows()
    if op == 'focus': return focus(q['h'])
    if op == 'ui': return ui(q['h'], q['text'], q['max'], q['timeout'])
    if op == 'at': return at(q['x'], q['y'])
    if op == 'focused':
        # Chromium marca con el foco también el documento: vale el más interior.
        f = next((e for e in reversed(ui(0, False, 200, 600)['els']) if 'f' in e[6]), None)
        return dict(name=f[0], role=f[1], password='p' in f[6]) if f else None
    apps = json.loads(os.environ.get('CLEAN_ASSISTANT_DEV_APPS', '{}'))
    if op == 'apps': return [[n, n] for n in apps]
    if op == 'launch':
        cmd = apps[q['target']] if q['kind'] == 'app' else os.environ.get('CLEAN_ASSISTANT_DEV_BROWSER', 'xdg-open') + " '" + q['target'].replace("'", '%27') + "'"
        subprocess.Popen(cmd, shell=True, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, start_new_session=True)
        return None
    if op == 'watch': return None
    raise Exception('orden desconocida ' + op)


out({'ev': 'ready'})
for line in sys.stdin:
    if not line.strip():
        continue
    q = json.loads(line)
    try:
        out({'id': q['id'], 'ok': True, 'r': handle(q)})
    except Exception as e:
        out({'id': q['id'], 'ok': False, 'err': '%s: %s' % (type(e).__name__, e)})
