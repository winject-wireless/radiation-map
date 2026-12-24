import test from "node:test";
import assert from "node:assert/strict";
import { decodeLink, encodeState, shareLink, sharedPart } from "../src/share.mjs";

const PAGE = "https://example.org/radiation-map/",
  state = {
    version: 1,
    stations: [{ name: "A", lat: 9.651, lon: 123.873 }, { name: "B", lat: -9.62, lon: 0 }],
    pairs: { origin: 0, candidate: 1 },
    fields: { metric: "out", radius: "3", text: "Zürich → ü?>~" },
    view: { center: [123.855, 9.64], zoom: 11.8, bearing: 0, pitch: 40 },
  };

test("A link gives back the state, from any page address", () => {
  for (const page of [PAGE, PAGE + "index.html?x=1", PAGE + "#s=old"]) {
    const link = shareLink(state, page);
    assert.match(link, /^https:\/\/example\.org\/radiation-map\/(index\.html)?#s=[\w-]+$/);
    assert.deepEqual(decodeLink(link), state);
    assert.deepEqual(decodeLink(sharedPart(new URL(link).hash)), state);
  }
});
test("Plain base64, padding and copied line breaks are read too", () => {
  const plain = Buffer.from(JSON.stringify(state)).toString("base64");
  assert.match(plain, /[+/=]/);
  for (const text of [plain, PAGE + "#s=" + plain, encodeURIComponent(plain), " " + plain.replace(/.{60}/g, "$&\n")])
    assert.deepEqual(decodeLink(text), state);
});
test("Coordinates keep 7 decimals", () => {
  const stations = [{ lat: 9.123456789, lon: 1 / 3 }, { lat: 1, lon: 2 }];
  assert.deepEqual(decodeLink(encodeState({ stations })).stations[0], { lat: 9.1234568, lon: 0.3333333 });
});
test("Anything else is refused with a reason", () => {
  const code = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  for (const [text, reason] of [
    ["", /no inputs/],
    [PAGE, /damaged/],
    [PAGE + "#other", /no inputs/],
    [PAGE + "#s=", /no inputs/],
    [encodeState(state).slice(0, 80), /damaged/],
    ["#s=%", /damaged/],
    [code(null), /no stations/],
    [code({ ...state, stations: "AB" }), /no stations/],
    [code({ ...state, stations: [{}] }), /no stations/],
    [code({ ...state, version: 0 }), /no stations/],
    [code({ ...state, version: 2 }), /newer/],
  ])
    assert.throws(() => decodeLink(text), reason, text);
  assert.equal(sharedPart(""), null);
  assert.equal(sharedPart("#x"), null);
});
