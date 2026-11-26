import fs from "node:fs";
import path from "node:path";
const root = path.resolve(process.env.DSH_INSTALL_DIR, "..");
const out = [];
function walk(dir, depth) {
  if (depth > 5) return;
  let entries; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (e.name === "node_modules" || e.name === "lib" || e.name === "locale") continue;
      walk(p, depth + 1);
    } else if (/\.(ts|tsx)$/.test(e.name) && !/\.d\.ts$/.test(e.name)) {
      const st = fs.statSync(p); if (st.size > 400_000) continue;
      const text = fs.readFileSync(p, "utf8");
      if (text.includes("sidebar.panellist") || text.includes("MainPanelId") || text.includes("selectPanel(")) {
        const lines = text.split(/\r?\n/);
        const hits = [];
        lines.forEach((l, i) => {
          if (/sidebar\.panellist|MainPanelId|selectPanel\(|panelId/i.test(l)) hits.push(`${i + 1}: ${l.trim().slice(0, 160)}`);
        });
        out.push(`== ${path.relative(root, p)}\n${hits.slice(0, 14).join("\n")}`);
      }
    }
  }
}
walk(root, 0);
fs.writeFileSync(path.join(root, "dsh-calendar", "panels.txt"), out.join("\n\n"), "utf8");
console.log("files", out.length);
