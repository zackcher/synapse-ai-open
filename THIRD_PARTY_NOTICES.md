# Third-party software

Synapse includes a utility subset of Open Edit, developed at VEED (https://www.veed.io/).

Copyright 2026 VEED LIMITED. Licensed under Apache License 2.0.

The complete upstream LICENSE and NOTICE are retained in src/server/vendor/open-edit/. The source is pinned to commit 7f212e0484a01d976fb3e68d4adc9f6373c19346 at https://github.com/veedstudio/open-edit.

Included utilities cover edit decision lists, precise cut graphs, transcript retiming, audio mixing and media probing. The retiming CLI has been removed and local binary configuration substituted; modified files carry notices. No VEED renderer, renderer browser, hosted feature, generation provider, login, account service or installation hook is included.

Inter and Space Grotesk are bundled locally under the SIL Open Font License 1.1. Their license texts accompany the font files in src/renderer/public/fonts/ and the built app's fonts/ directory.

Synapse's existing application license remains in LICENSE.
