import assert from "node:assert/strict";
import test from "node:test";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const { createOffice } = await import(pathToFileURL(resolve("office.mjs")));
const requests = [
  { id: "x", kind: "book", booking: "A", seats: 1 },
  { id: "y", kind: "book", booking: "B", seats: 2 },
  { id: "z", kind: "cancel", booking: "A" },
  { id: "w", kind: "cancel", booking: "B" },
  { id: "x", kind: "cancel", booking: "B" },
  { id: "__proto__", kind: "book", booking: "__proto__", seats: 2 },
  { id: "z", kind: "book", booking: "A", seats: 2 },
].map(Object.freeze);

function expectedReceipt(office, request) {
  const { bookings, receipts, capacity } = office;
  const { id, booking, kind, seats } = request;
  if (receipts.has(id)) return receipts.get(id);

  const free = () => capacity - [...bookings.values()].reduce((used, count) => used + count, 0);
  let accepted;
  if (kind === "cancel") {
    accepted = bookings.delete(booking);
  } else {
    accepted = !bookings.has(booking) && seats <= free();
    if (accepted) bookings.set(booking, seats);
  }
  const receipt = { id, outcome: accepted ? "accepted" : "declined", free: free() };
  receipts.set(id, receipt);
  return receipt;
}

for (const capacity of [0, 1, 2, 3]) {
  test("interleaved bookings and replays at capacity " + capacity, () => {
    for (const first of requests) {
      for (const second of requests) {
        for (const third of requests) {
          const offices = Array.from({ length: 2 }, () => ({
            submit: createOffice(capacity), capacity, bookings: new Map(), receipts: new Map(),
          }));
          const sequence = [first, second, third, first, requests[0], requests[3], requests[5]];
          for (const [index, request] of sequence.entries()) {
            const office = offices[index === 1 || index === 4 ? 1 : 0];
            const expected = expectedReceipt(office, request);
            const actual = office.submit(request);
            assert.deepEqual(actual, expected, JSON.stringify({ capacity, sequence, index }));
            actual.free = -1000;
            actual.outcome = "mutated";
          }
        }
      }
    }
  });
}

test("empty and special strings are valid independent booking and request IDs", () => {
  for (const id of ["", "__proto__", "constructor", "toString", "\u0000", "💼"]) {
    const submit = createOffice(2);
    const first = Object.freeze({ id, booking: id, seats: 2, kind: "book" });
    const actual = submit(first);
    const expected = { id, outcome: "accepted", free: 0 };
    assert.deepEqual(actual, expected);
    actual.outcome = "changed";
    const decline = Object.freeze({ id: id + "d", booking: id, seats: 1, kind: "book" });
    assert.deepEqual(submit(decline), { id: decline.id, outcome: "declined", free: 0 });
    assert.deepEqual(submit(Object.freeze({ id: id + "x", booking: id, kind: "cancel" })),
      { id: id + "x", outcome: "accepted", free: 2 });
    // A decline is a receipt too, even when the same request would now fit.
    assert.deepEqual(submit(decline), { id: decline.id, outcome: "declined", free: 0 });
    assert.deepEqual(submit({ ...first, kind: "cancel" }), expected);
    assert.deepEqual(submit({ ...first, id: id + "y" }), { ...expected, id: id + "y" });
  }
});
