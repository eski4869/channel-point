"use strict";
// Gives back what the double-charging took: the second of each pair of
// identical spends made within 300ms of the first, which is the signature of
// one chat message handled by two paths at once. A human cannot type the same
// command twice that fast.
//
// Dry run by default. Pass --apply to write.
const { DatabaseSync } = require("node:sqlite");
const apply = process.argv.includes("--apply");
const db = new DatabaseSync("kinerium.db");

const doubles = db.prepare(`
  SELECT b.id AS dupe, a.event_type, u.user_name, a.user_id, a.amount
  FROM point_events a
  JOIN point_events b
    ON b.user_id = a.user_id AND b.event_type = a.event_type
   AND b.amount = a.amount AND b.id > a.id
   AND b.created_at - a.created_at BETWEEN 0 AND 300
  JOIN users u ON u.user_id = a.user_id
  WHERE a.amount < 0
  ORDER BY b.id
`).all();

if (doubles.length === 0) { console.log("nothing to give back"); process.exitCode = 0; }

let total = 0;
for (const d of doubles) {
  console.log(`  ${d.user_name.padEnd(12)} +${-d.amount} (${d.event_type}, undoing event ${d.dupe})`);
  total += -d.amount;
}
console.log(`\n${doubles.length} refunds, ${total} kinerium`);

if (!apply) { console.log("\nDry run. Pass --apply to write."); process.exitCode = 0; }
else {
  const now = Date.now();
  db.exec("BEGIN");
  try {
    const type = "double_charge_refund";
    db.prepare("INSERT OR IGNORE INTO event_types (name) VALUES (?)").run(type);
    const ins = db.prepare(
      "INSERT INTO point_events (user_id, amount, event_type, created_at) VALUES (?, ?, ?, ?)"
    );
    for (const d of doubles) ins.run(d.user_id, -d.amount, type, now);
    db.exec("COMMIT");
    console.log(`\nGave back ${total} kinerium.`);
  } catch (e) { db.exec("ROLLBACK"); console.error("rolled back:", e.message); process.exitCode = 1; }
}
