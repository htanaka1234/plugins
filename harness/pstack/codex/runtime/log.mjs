import { appendFileSync, mkdirSync, statSync } from "node:fs";
import { dirname } from "node:path";

const [, , log, ...cells] = process.argv;
if (!log || cells.length !== 5) {
  console.error("Usage: node log.mjs <logfile> <phase> <decision> <why> <evidence> <result>");
  process.exit(1);
}

mkdirSync(dirname(log), { recursive: true });
const header = statSync(log, { throwIfNoEntry: false })?.size ? "" : "ts\tphase\tdecision\twhy\tevidence\tresult\n";
const clean = cells.map((cell) => cell.replace(/[\t\r\n\0]/g, " ").replace(/^( *)([=+@-])/, "'$1$2"));
const timestamp = new Date().toISOString();
appendFileSync(log, `${header}${[timestamp, ...clean].join("\t")}\n`, "utf8");
