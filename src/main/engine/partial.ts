// Lee los pasos del plan mientras el modelo todavía lo está escribiendo. El JSON de la herramienta llega a
// trozos ({"steps":["open spo…); en cuanto una cadena de "steps" se cierra, ya se puede ejecutar.

export class PartialSteps {
  private buf = '';
  private pos = 0;
  private inside = false;
  private finished = false;

  /** Añade un trozo y devuelve los pasos que se han completado con él. */
  push(chunk: string): string[] {
    this.buf += chunk;
    const out: string[] = [];
    if (this.finished) return out;
    if (!this.inside) {
      const m = /"steps"\s*:\s*\[/.exec(this.buf);
      if (!m) return out;
      this.inside = true;
      this.pos = m.index + m[0].length;
    }
    for (;;) {
      while (this.pos < this.buf.length && /[\s,]/.test(this.buf[this.pos])) this.pos++;
      if (this.pos >= this.buf.length) return out;
      if (this.buf[this.pos] !== '"') {
        // "]" = fin de la lista; cualquier otra cosa no es una cadena y se deja para el JSON completo.
        this.finished = true;
        return out;
      }
      let i = this.pos + 1;
      while (i < this.buf.length && this.buf[i] !== '"') i += this.buf[i] === '\\' ? 2 : 1;
      if (i >= this.buf.length) return out; // cadena a medias
      try {
        out.push(JSON.parse(this.buf.slice(this.pos, i + 1)) as string);
      } catch {
        this.finished = true;
        return out;
      }
      this.pos = i + 1;
    }
  }
}
