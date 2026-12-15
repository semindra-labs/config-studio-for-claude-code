// Expands test/fixtures into a real folder tree for F5. Files are stored under "dot-" names
// because git can't hold a .git folder, and so Claude Code doesn't read them as this repo's own config.
// CLAUDE.fixture.md becomes CLAUDE.md for the same reason. __FIXTURES__ becomes the target folder.
const fs = require('fs');
const path = require('path');

const MARKER = '.config-studio-fixtures';

function expand(from, to, root) {
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const target = path.join(to, entry.name.replace(/^dot-/, '.').replace('.fixture.', '.'));
    if (entry.isDirectory()) expand(path.join(from, entry.name), target, root);
    else {
      const text = fs.readFileSync(path.join(from, entry.name), 'utf8');
      fs.writeFileSync(target, text.replaceAll('__FIXTURES__', root.replaceAll('\\', '/')));
    }
  }
}

function expandFixtures(target) {
  // Only ever replace a folder this script made.
  if (fs.existsSync(target) && fs.readdirSync(target).length > 0) {
    if (!fs.existsSync(path.join(target, MARKER))) throw new Error(`${target} wasn't made by this script; not touching it`);
    fs.rmSync(target, { recursive: true, force: true });
  }
  expand(path.join(__dirname, '..', 'test', 'fixtures'), target, target);
  fs.writeFileSync(path.join(target, MARKER), '');
}

module.exports = { expandFixtures };
if (require.main === module) {
  const target = path.resolve(process.argv[2] || '.fixtures');
  expandFixtures(target);
  console.log(`Fixtures written to ${target}`);
}
