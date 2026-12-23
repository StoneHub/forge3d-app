# forge3d.space site

Static landing page served by Firebase Hosting site `forge3d-space` (project `possible-haven-471616-f0`, target `forge3d-site` in `.firebaserc`). Security headers, including a strict CSP with no inline scripts or styles, are set in the root `firebase.json`.

Deploy (needs a Firebase login with access to the project):

```bash
npm run deploy:site
```

Pushes to `main` that touch `site/` also start `.github/workflows/deploy-site.yml`. Its Google Cloud sign-in was still being refused on 2026-12-14 (the identity provider only accepts StoneHub/monroes-tech), so check the run, and deploy by hand if it failed.

The page shows the app instead of describing it (Monroe, 2026-12-23): names, clips and install steps, with no descriptive copy.

Screenshots are WebP copies of `docs/screenshots/`. Fonts (Chivo and Chivo Mono, SIL OFL) are served from `assets/fonts/`. If you add a third-party script, font or image host, add it to the CSP in `firebase.json` first.

Browsers may keep the CSS and scripts for an hour after a deploy. When you change one, bump its `?v=` date in `index.html` (and `404.html` for the CSS).

## The vessel

`vase.js` draws the shape in `scripts/site-demos/models/twisted_vessel.scad` on a canvas, with its dimensions in SVG, and redraws it as the sliders move. It does not run OpenSCAD. Without JavaScript the page shows a still from the app.

## Feature demos

The Live build, Dimensions and Measure clips are looping MP4s in `assets/demos/`. To re-record them after UI changes, see `scripts/site-demos/README.md`.

## Looping clips

The code-to-print illustration (`assets/loops/code-to-print.mp4`) shows the whole `vessel.scad` and the real 22,344-triangle export; it shows no file size because v3.2.0 writes ASCII STL. Its source is `media-src/forge3d/pipeline.html` in StoneHub/monroes-tech.

`loops.js` plays each clip only while it is on screen, and leaves it paused on its poster under reduced motion or Save-Data. Without JavaScript the clips show their posters with native controls.
