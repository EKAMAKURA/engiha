// src/app.html に部品を埋め込んで public/index.html（公開する1ファイル）を作る
const fs = require('fs');
const path = require('path');
const read = (p) => fs.readFileSync(path.join(__dirname, p), 'utf8');
// お題データ（data/odai.json、原本の写し）は window.ENGIHA_ODAI として埋め込む
const odaiJs = () => {
  const json = JSON.stringify(JSON.parse(read('data/odai.json'))).replace(/</g, String.fromCharCode(92) + 'u003c');
  return 'window.ENGIHA_ODAI = ' + json + ';';
};
// 部品を足したら、ここと app.html の /*__名前__*/ を足す
const parts = { ICONS: 'src/icons.js', FAMNET: 'src/famnet.js', ODAI: odaiJs, ENGINE: 'src/engine.js', GAME: 'src/game.js' };
let out = read('src/app.html');
for (const [k, f] of Object.entries(parts)) {
  const code = typeof f === 'function' ? f() : read(f);
  if (/<\/script/i.test(code)) throw new Error(k + ' に </script が含まれています');
  const mark = '/*__' + k + '__*/';
  if (out.split(mark).length !== 2) throw new Error('テンプレートの ' + mark + ' が1つではありません');
  out = out.replace(mark, () => code);
}
fs.mkdirSync(path.join(__dirname, 'public'), { recursive: true });
fs.writeFileSync(path.join(__dirname, 'public', 'index.html'), out);
console.log('built public/index.html (' + out.length + ' chars)');
