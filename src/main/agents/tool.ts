// La herramienta que comparten todos los proveedores: un plan de pasos cortos por llamada.
import type { See } from '../desktop';

export const PC_TOOL = {
  name: 'pc',
  description: `Ejecuta un plan de pasos en el PC del usuario, en orden, y devuelve cómo ha quedado la pantalla: ventana activa, controles numerados (#n tipo "nombre" @x,y) y texto visible. Un paso por cadena:
open Spotify · open https://web.com/ruta · open spotify:search:lofi — abre una app, web o enlace; si ya está abierta la trae al frente
click "Buscar" · click #12 · click 640,360 — por su nombre visible (lo mejor), por número de la última lista o por coordenadas @x,y. Vale una parte del nombre, pero que sea concreta: tras buscar lofi, click "Reproducir lofi" y no "Reproducir", que puede ser otro botón. Si hay varios iguales: click "Reproducir" 2. También doubleclick, rightclick, ctrl+click
fill "Buscar" = lofi beats\\n — pulsa el campo, borra lo que tenga y escribe; \\n al final pulsa Enter
type texto\\n — escribe donde esté el foco (texto tal cual, sin comillas)
key ctrl+l · key enter · key down x3
scroll down 5 · scroll down 5 at "Lista"
wait "Texto" — solo si tienes que esperar algo concreto que no vas a pulsar
window Chrome · hover "Menú" · drag 10,20 > 300,20 · screen 2
read — incluye todo el texto de la ventana en el resultado
look — añade una captura de pantalla (lento: solo si la lista de controles no basta)
No pongas esperas ni look entre pasos: cada paso espera solo a que su elemento aparezca (hasta 6 s) y a que la pantalla se asiente, y al final siempre recibes la lista. Si un paso falla, el plan se detiene ahí y te dice por qué.`,
  schema: {
    type: 'object' as const,
    properties: {
      steps: { type: 'array' as const, items: { type: 'string' as const }, description: 'Pasos en orden.' },
      see: { type: 'string' as const, enum: ['auto', 'image', 'text', 'none'], description: 'Qué devolver al final. auto (por defecto): texto, y captura solo si la app no expone sus controles.' },
    },
    required: ['steps'],
  },
};

export interface PcArgs {
  steps: string[];
  see: See;
}

/** Valida lo que manda el modelo; acepta una cadena suelta con varias líneas. */
export function parsePcArgs(input: unknown): PcArgs {
  const o = (input ?? {}) as { steps?: unknown; see?: unknown };
  let steps: unknown = o.steps;
  if (typeof steps === 'string') {
    try {
      steps = JSON.parse(steps) as unknown;
    } catch {
      steps = (steps as string).split('\n').filter((l) => l.trim());
    }
  }
  const list = Array.isArray(steps) ? steps.filter((s): s is string => typeof s === 'string' && s.trim() !== '') : [];
  const see = o.see === 'image' || o.see === 'text' || o.see === 'none' ? o.see : 'auto';
  return { steps: list, see };
}
