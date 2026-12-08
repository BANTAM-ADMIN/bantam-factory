import assert from "node:assert/strict";
import { createStock } from "./stock.mjs";

const stock = createStock(3);
assert.equal(stock.book("A", 2), true);
assert.equal(stock.book("B", 2), false);
assert.equal(stock.free(), 1);
assert.equal(stock.cancel("A"), true);
assert.equal(stock.free(), 3);
