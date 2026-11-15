const assert = require('node:assert');
const { parseUsers, addYellow } = require('./logic');

assert.deepStrictEqual(parseUsers('<@111> <@!222> hi <@111>'), ['111', '222']);
assert.deepStrictEqual(parseUsers('nobody here'), []);

assert.deepStrictEqual(addYellow(0), { stage: 'yellow', step: 1, count: 1 });
assert.deepStrictEqual(addYellow(1), { stage: 'yellow', step: 2, count: 2 });
assert.deepStrictEqual(addYellow(2), { stage: 'red', step: 3, count: 3 });
assert.deepStrictEqual(addYellow(3), { stage: 'green', step: 4, count: 0 });
assert.deepStrictEqual(addYellow(9), { stage: 'green', step: 4, count: 0 }); // bad stored value still caps at green

console.log('all tests passed');
