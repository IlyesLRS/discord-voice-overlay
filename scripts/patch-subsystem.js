// Passe un .exe Windows du sous-système « console » (3) à « fenêtre » (2) :
// plus aucune fenêtre noire ne s'ouvre au lancement.
const fs = require('fs');
const file = process.argv[2];
const buf = fs.readFileSync(file);
const pe = buf.readUInt32LE(0x3c);
if (buf.toString('latin1', pe, pe + 4) !== 'PE\0\0') throw new Error('Pas un exécutable PE');
const subsystemOffset = pe + 4 + 20 + 68; // en-tête optionnel, champ Subsystem (PE32 et PE32+)
const before = buf.readUInt16LE(subsystemOffset);
buf.writeUInt16LE(2, subsystemOffset);
fs.writeFileSync(file, buf);
console.log(`Subsystem ${before} -> 2 (${file})`);
