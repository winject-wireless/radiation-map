import test from "node:test";
import assert from "node:assert/strict";
import { History } from "../src/history.mjs";

test("Undo and redo walk through the recorded states", () => {
  const h = new History("a");
  assert.equal(h.undo(), null);
  assert.equal(h.redo(), null);
  assert.ok(h.record("b"));
  assert.ok(h.record("c"));
  assert.equal(h.undo(), "b");
  assert.equal(h.undo(), "a");
  assert.deepEqual([h.canUndo, h.canRedo], [false, true]);
  assert.equal(h.undo(), null);
  assert.equal(h.redo(), "b");
  assert.equal(h.redo(), "c");
  assert.equal(h.redo(), null);
});
test("The same state is no step and keeps what can be redone, a new one drops it", () => {
  const h = new History("a");
  h.record("b");
  h.undo();
  assert.equal(h.record("a"), false);
  assert.ok(h.canRedo);
  h.record("c");
  assert.equal(h.canRedo, false);
  assert.equal(h.undo(), "a");
});
test("The oldest steps go first", () => {
  const h = new History(0, 3);
  for (let i = 1; i <= 10; i++) h.record(i);
  assert.deepEqual([h.undo(), h.undo(), h.undo(), h.undo()], [9, 8, 7, null]);
});
