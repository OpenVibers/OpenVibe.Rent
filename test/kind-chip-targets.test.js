'use strict';
// The kind chips under Look elsewhere on a touch screen (12-09, UI note #374: Houses measured 75 x 38 px, its neighbours
// the same 37 px). Each .ew-kind is a 44 px target on a touch screen.
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const css = fs.readFileSync(path.join(__dirname, '..', 'public', 'css', 'everywhere.css'), 'utf8');
assert.match(css, /@media \(pointer: coarse\) \{ \.ew-kind \{[^}]*min-height: 44px/, 'each kind chip is at least 44 px tall on a touch screen');
console.log('kind-chip-targets: the Look elsewhere chips are 44 px on a touch screen: passed');
