import { expect, it } from "vitest";
import { dialects } from "./dialects";

function keywordsIn(sql: string, engine: "postgres" | "mysql"): string[] {
  const found: string[] = [];
  dialects[engine].language.parser.parse(sql).iterate({
    enter: (node) => {
      if (node.name === "Keyword") found.push(sql.slice(node.from, node.to));
    },
  });
  return found;
}

it("mengenali keyword, termasuk yang ada di ujung baris daftar", () => {
  const sql = "DELETE FROM a JOIN b WHERE c ORDER BY d FOR UPDATE COMMIT";
  const expected = ["DELETE", "FROM", "JOIN", "WHERE", "ORDER", "BY", "FOR", "UPDATE", "COMMIT"];
  expect(keywordsIn(sql, "postgres")).toEqual(expected);
  expect(keywordsIn(sql, "mysql")).toEqual(expected);
  expect(keywordsIn("SELECT id, name FROM t", "postgres")).toEqual(["SELECT", "FROM"]);
});
