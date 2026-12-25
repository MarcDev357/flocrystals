// A throwaway sandbox store with sample products, for Lighthouse in CI and for local work without setup.
'use strict';
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { loadConfig } = require('../src/config'), { createApp } = require('../src/server'), { seed } = require('../src/seed');
const port = Number(process.env.PORT || 8805);
(async () => {
  const cfg = loadConfig({ APP_ENV: 'sandbox', BASE_URL: `http://localhost:${port}`, PORT: String(port), APP_SECRET: crypto.randomBytes(32).toString('hex'), DATA_DIR: fs.mkdtempSync(path.join(os.tmpdir(), 'flo-ci-')) });
  const app = createApp(cfg, { quiet: true }); await seed(app);
  app.server.listen(port, '127.0.0.1', () => console.log(`listening on ${port}`));
})();
