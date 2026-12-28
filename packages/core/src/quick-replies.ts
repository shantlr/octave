const open = "<suggestions>";
const close = "</suggestions>";

/** Keep private metadata out of entries even when either tag spans several events. */
export class QuickReplies {
  #line = "";
  #fence = "";
  #pending = "";
  #block = "";
  #inside = false;
  #closed = false;
  #invalid = false;

  read(chunk: string) {
    let visible = "";
    for (const char of chunk) {
      if (this.#closed) {
        if (!char.trim()) continue;
        this.#invalid = true;
        this.#closed = false;
      }
      if (this.#inside) {
        this.#block += char;
        if (char === ">" && this.#block.endsWith(close)) {
          this.#inside = false;
          this.#closed = true;
        }
        continue;
      }
      if (!this.#fence && (char === "<" || this.#pending)) {
        if (open.startsWith(this.#pending + char)) {
          this.#pending += char;
          if (this.#pending === open) {
            this.#inside = true;
            this.#pending = "";
          }
          continue;
        }
        visible += this.#pending;
        this.#line += this.#pending;
        this.#pending = "";
        if (char === "<") {
          this.#pending = char;
          continue;
        }
      }
      visible += char;
      if (char === "\n") this.#endLine();
      else this.#line += char;
    }
    return visible;
  }

  #endLine() {
    const line = this.#line.trim();
    const marker = /^(`{3,}|~{3,})/.exec(line)?.[0];
    if (!this.#fence) this.#fence = marker ?? "";
    else if (marker?.startsWith(this.#fence) && marker === line) this.#fence = "";
    this.#line = "";
  }

  /** A lone less-than sign can end an ordinary answer. */
  finish() {
    return this.#pending === "<" ? this.#pending : "";
  }

  labels(): string[] | undefined {
    if (this.#invalid || !this.#closed) return;
    try {
      const values: unknown = JSON.parse(this.#block.slice(0, -close.length));
      if (!Array.isArray(values) || !values.length || values.length > 3 || new Set(values).size !== values.length) return;
      if (values.every((s): s is string => typeof s === "string" && !!s && s === s.trim() && s.length <= 80 && !/[\p{Cc}\u2028\u2029]/u.test(s))) return values;
    } catch {
      // Malformed metadata is still private.
    }
  }
}
