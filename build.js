'use strict';
// This plugin is written by hand as plain JavaScript, so there is nothing to compile: the build copies the source (src/main.js) to
// the files Obsidian loads (main.js, and dist/main.js with the manifest and styles beside it), byte for byte.
const fs = require('fs');
const path = require('path');

const root = __dirname;
const source = fs.readFileSync(path.join(root, 'src', 'main.js'));

function write(file, data) {
	const out = path.join(root, file);
	fs.mkdirSync(path.dirname(out), { recursive: true });
	fs.writeFileSync(out, data);
}

write('main.js', source);
write(path.join('dist', 'main.js'), source);
for (const name of ['manifest.json', 'styles.css']) {
	if (fs.existsSync(path.join(root, name))) write(path.join('dist', name), fs.readFileSync(path.join(root, name)));
}
console.log('Built main.js and dist/main.js from src/main.js (' + source.length + ' bytes).');
