#!/usr/bin/env node
/**
 * validate-skills.mjs — Validates skills/manifest.json, skill directory parity,
 * YAML frontmatter in every SKILL.md, and relative reference/script links.
 *
 * Zero external dependencies (Node.js 20+ ESM).
 * Usage: node skills/validate-skills.mjs
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SKILLS_DIR = path.dirname(fileURLToPath(import.meta.url));
const MANIFEST_PATH = path.join(SKILLS_DIR, "manifest.json");
const VALID_TIERS = new Set(["core", "bundled", "community"]);
const SKILL_NAME_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * Parse and validate YAML frontmatter delimited by `---` lines.
 * Supports flat key/value pairs, quoted strings, booleans/numbers, and simple lists.
 */
function parseFrontmatter(content, relPath) {
  const normalized = content.replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) {
    throw new Error(`${relPath}: missing opening '---' YAML frontmatter delimiter on line 1`);
  }

  const endIdx = normalized.indexOf("\n---\n", 4);
  const altEndIdx = normalized.endsWith("\n---") ? normalized.length - 4 : -1;
  const closingIdx = endIdx !== -1 ? endIdx : altEndIdx;
  if (closingIdx === -1) {
    throw new Error(`${relPath}: missing closing '---' YAML frontmatter delimiter`);
  }

  const rawYaml = normalized.slice(4, closingIdx);
  const body = normalized.slice(closingIdx + 5).trim();
  const lines = rawYaml.split("\n");
  const data = {};
  let currentListKey = null;

  for (let idx = 0; idx < lines.length; idx += 1) {
    const lineNo = idx + 2;
    const rawLine = lines[idx];
    if (!rawLine.trim() || rawLine.trim().startsWith("#")) {
      continue;
    }
    if (rawLine.includes("\t")) {
      throw new Error(`${relPath}:${lineNo}: YAML frontmatter must not contain tab characters`);
    }

    const listMatch = rawLine.match(/^\s+-\s+(.*)$/);
    if (listMatch) {
      if (!currentListKey) {
        throw new Error(`${relPath}:${lineNo}: list item without parent key`);
      }
      data[currentListKey].push(unquoteYamlScalar(listMatch[1].trim(), relPath, lineNo));
      continue;
    }

    const kvMatch = rawLine.match(/^([A-Za-z_][A-Za-z0-9_-]*):\s*(.*)$/);
    if (!kvMatch) {
      throw new Error(`${relPath}:${lineNo}: invalid YAML frontmatter line: "${rawLine}"`);
    }

    const [, key, rawVal] = kvMatch;
    if (Object.prototype.hasOwnProperty.call(data, key)) {
      throw new Error(`${relPath}:${lineNo}: duplicate frontmatter key '${key}'`);
    }

    if (rawVal === "") {
      data[key] = [];
      currentListKey = key;
    } else {
      currentListKey = null;
      data[key] = unquoteYamlScalar(rawVal.trim(), relPath, lineNo);
    }
  }

  return { data, body };
}

function unquoteYamlScalar(val, relPath, lineNo) {
  if (val.startsWith('"')) {
    if (!val.endsWith('"') || val.length < 2) {
      throw new Error(`${relPath}:${lineNo}: unterminated double-quoted string`);
    }
    return JSON.parse(val);
  }
  if (val.startsWith("'")) {
    if (!val.endsWith("'") || val.length < 2) {
      throw new Error(`${relPath}:${lineNo}: unterminated single-quoted string`);
    }
    return val.slice(1, -1).replace(/''/g, "'");
  }
  if (val === "true") return true;
  if (val === "false") return false;
  return val;
}

function listSupportingFiles(skillDir) {
  const found = [];
  for (const sub of ["references", "scripts"]) {
    const subDir = path.join(skillDir, sub);
    if (!fs.existsSync(subDir)) continue;
    for (const entry of fs.readdirSync(subDir, { withFileTypes: true })) {
      if (entry.isFile()) {
        found.push(`${sub}/${entry.name}`);
      }
    }
  }
  return found;
}

function checkRelativeLinks(body, skillDir, relSkillMd, errors) {
  const linkRe = /\[[^\]]+\]\(([^)]+)\)/g;
  let match;
  while ((match = linkRe.exec(body)) !== null) {
    const href = match[1].trim();
    if (/^(https?:|mailto:|#|navis-file:)/.test(href)) continue;
    const cleanTarget = href.split("#")[0];
    if (!cleanTarget) continue;

    const resolved = path.resolve(skillDir, cleanTarget);
    const relFromSkill = path.relative(skillDir, resolved);
    if (relFromSkill.startsWith("..") || path.isAbsolute(relFromSkill)) {
      errors.push(`${relSkillMd}: link escapes skill directory: '${href}'`);
      continue;
    }
    if (!fs.existsSync(resolved)) {
      errors.push(`${relSkillMd}: broken relative link '${href}'`);
    }
  }
}

function main() {
  const errors = [];

  if (!fs.existsSync(MANIFEST_PATH)) {
    console.error(`FAIL: missing ${MANIFEST_PATH}`);
    process.exit(1);
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
  } catch (err) {
    console.error(`FAIL: invalid JSON in skills/manifest.json: ${err.message}`);
    process.exit(1);
  }

  if (manifest.schemaVersion !== 1) {
    errors.push(`manifest.json: expected schemaVersion === 1, got ${manifest.schemaVersion}`);
  }
  if (!Array.isArray(manifest.skills) || manifest.skills.length === 0) {
    errors.push("manifest.json: 'skills' must be a non-empty array");
  }

  // Discover all skill subdirectories on disk
  const diskDirs = new Set(
    fs
      .readdirSync(SKILLS_DIR, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("."))
      .map((d) => d.name)
  );

  const seenNames = new Set();
  const summaries = [];

  for (const entry of manifest.skills || []) {
    const label = entry?.name || "<unnamed>";

    for (const field of ["name", "description", "tier", "category", "entry"]) {
      if (typeof entry?.[field] !== "string" || entry[field].trim().length === 0) {
        errors.push(`manifest.json[${label}]: missing or empty required field '${field}'`);
      }
    }

    if (typeof entry?.name === "string") {
      if (!SKILL_NAME_RE.test(entry.name)) {
        errors.push(`manifest.json[${label}]: invalid kebab-case skill name '${entry.name}'`);
      }
      if (seenNames.has(entry.name)) {
        errors.push(`manifest.json: duplicate skill name '${entry.name}'`);
      }
      seenNames.add(entry.name);
    }

    if (entry?.tier && !VALID_TIERS.has(entry.tier)) {
      errors.push(`manifest.json[${label}]: invalid tier '${entry.tier}'`);
    }

    const expectedEntry = `${entry?.name}/SKILL.md`;
    if (entry?.entry !== expectedEntry) {
      errors.push(`manifest.json[${label}]: entry '${entry?.entry}' must equal '${expectedEntry}'`);
    }

    const skillDir = path.resolve(SKILLS_DIR, entry?.name || "");
    const skillMdPath = path.resolve(SKILLS_DIR, entry?.entry || "");
    if (!skillMdPath.startsWith(SKILLS_DIR + path.sep)) {
      errors.push(`manifest.json[${label}]: entry escapes skills directory`);
      continue;
    }

    if (!fs.existsSync(skillDir) || !fs.statSync(skillDir).isDirectory()) {
      errors.push(`manifest.json[${label}]: directory 'skills/${entry.name}' does not exist`);
      continue;
    }
    if (!fs.existsSync(skillMdPath)) {
      errors.push(`manifest.json[${label}]: missing '${entry.entry}'`);
      continue;
    }

    const relSkillMd = `skills/${entry.entry}`;
    try {
      const content = fs.readFileSync(skillMdPath, "utf8");
      const { data: fm, body } = parseFrontmatter(content, relSkillMd);

      if (fm.name !== entry.name) {
        errors.push(`${relSkillMd}: frontmatter name '${fm.name}' !== manifest name '${entry.name}'`);
      }
      if (typeof fm.description !== "string" || fm.description.trim().length < 20) {
        errors.push(`${relSkillMd}: frontmatter description must be a descriptive string (>= 20 chars)`);
      }
      if (fm.tier && fm.tier !== entry.tier) {
        errors.push(`${relSkillMd}: frontmatter tier '${fm.tier}' !== manifest tier '${entry.tier}'`);
      }
      if (fm.category && fm.category !== entry.category) {
        errors.push(
          `${relSkillMd}: frontmatter category '${fm.category}' !== manifest category '${entry.category}'`
        );
      }
      if (body.length < 100) {
        errors.push(`${relSkillMd}: markdown body is too short (${body.length} chars)`);
      }

      const supportFiles = listSupportingFiles(skillDir);
      if (supportFiles.length === 0) {
        errors.push(`skills/${entry.name}: must include at least one file under references/ or scripts/`);
      }

      checkRelativeLinks(body, skillDir, relSkillMd, errors);
      summaries.push({
        name: entry.name,
        tier: entry.tier,
        category: entry.category,
        supportCount: supportFiles.length,
        supportFiles,
      });
    } catch (err) {
      errors.push(err.message);
    }
  }

  for (const dirName of diskDirs) {
    if (!seenNames.has(dirName)) {
      errors.push(`skills/${dirName}: directory exists on disk but is missing from skills/manifest.json`);
    }
  }

  if (errors.length > 0) {
    console.error(`FAIL: ${errors.length} skill validation error(s):`);
    for (const err of errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }

  console.log(`PASS: Validated ${summaries.length} built-in Cowork skills against skills/manifest.json:`);
  for (const s of summaries) {
    console.log(`  - ${s.name} [${s.tier}/${s.category}] (${s.supportFiles.join(", ")})`);
  }
}

main();
