import { readFileSync, writeFileSync, mkdirSync, copyFileSync, cpSync } from 'node:fs';

const assets = {};
for (const [name, mime] of Object.entries({
  'index.html': 'text/html;charset=utf-8', 'app.js': 'text/javascript;charset=utf-8',
  'style.css': 'text/css;charset=utf-8', 'logo.svg': 'image/svg+xml',
  'ideas.webp': 'image/webp', 'sky.webp': 'image/webp'
})) {
  const bytes = readFileSync('public/' + name);
  assets['/' + name] = [mime, bytes.toString('base64')];
}
mkdirSync('dist/server', { recursive: true });
mkdirSync('dist/.openai', { recursive: true });
copyFileSync('.openai/hosting.json', 'dist/.openai/hosting.json');
cpSync('drizzle', 'dist/.openai/drizzle', { recursive: true });
writeFileSync('dist/server/index.js', 'const assets = ' + JSON.stringify(assets) + ';\n' + readFileSync('worker.js', 'utf8'));
