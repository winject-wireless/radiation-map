// Undo and redo over states kept as text. The newest one is the state on screen.
export class History {
  #past = [];
  #future = [];
  #now;
  constructor(now, limit = 100) {
    this.#now = now;
    this.limit = limit;
  }
  get canUndo() {
    return this.#past.length > 0;
  }
  get canRedo() {
    return this.#future.length > 0;
  }
  // Returns whether the state is a new one. A new state drops what was undone before.
  record(state) {
    if (state === this.#now) return false;
    this.#past.push(this.#now);
    if (this.#past.length > this.limit) this.#past.shift();
    this.#future = [];
    this.#now = state;
    return true;
  }
  undo() {
    return this.#move(this.#past, this.#future);
  }
  redo() {
    return this.#move(this.#future, this.#past);
  }
  // The state to show now, or null at the end.
  #move(from, to) {
    if (!from.length) return null;
    to.push(this.#now);
    return (this.#now = from.pop());
  }
}
