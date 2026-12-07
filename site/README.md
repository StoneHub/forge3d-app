# forge3d.space site

Static landing page served by Firebase Hosting site `forge3d-space` (project `possible-haven-471616-f0`, target `forge3d-site` in `.firebaserc`). Security headers, including a strict CSP with no inline scripts or styles, are set in the root `firebase.json`.

Deploy (needs a Firebase login with access to the project):

```bash
npm run deploy:site
```

Screenshots are WebP copies of `docs/screenshots/`. If you add a third-party script, font or image host, add it to the CSP in `firebase.json` first.

## Feature demos

The Live build, Dimension brackets and Measure tool cards link to looping MP4s in `assets/demos/`. `demos.js` opens them in a dialog (the links still work without JavaScript). To re-record them after UI changes, see `scripts/site-demos/README.md`.

## Looping clips

The code-to-print illustration (`assets/loops/code-to-print.mp4`) shows the whole `vessel.scad` and the real 22,344-triangle export; it shows no file size because v3.2.0 writes ASCII STL. Its source is `media-src/forge3d/pipeline.html` in StoneHub/monroes-tech.

The hero clip (`assets/loops/code-to-model.mp4`, poster `code-to-model.jpg`) is a stop-motion capture of the app made for monroes.tech. It was recorded in v3.0.2; the toolbar, Measure and dimension brackets it shows are unchanged in v3.2.0. Re-capture it at the next release. `loops.js` plays it only while it is on screen, pauses it while a demo dialog is open, and leaves it paused on its poster under reduced motion or Save-Data. Without JavaScript it shows the poster with native controls.
