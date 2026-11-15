// Every <@id> / <@!id> mention in the text, without duplicates.
const parseUsers = (text) => [...new Set([...text.matchAll(/<@!?(\d+)>/g)].map((m) => m[1]))];

// The star roles, in order. Only one of these is worn at a time.
const LADDER = ['yellow', 'red', 'green'];
// What each /yellow gives: 1st and 2nd = yellow, 3rd = red (timeout), 4th = green (kick/ban).
const STEPS = ['yellow', 'yellow', 'red', 'green'];

// One more yellow. Returns the stage and step reached; the count resets after the green star.
function addYellow(count) {
  const step = Math.min(count + 1, STEPS.length);
  return { stage: STEPS[step - 1], step, count: step === STEPS.length ? 0 : step };
}

module.exports = { parseUsers, addYellow, LADDER, STEPS };
