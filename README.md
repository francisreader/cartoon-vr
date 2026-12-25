# Cartoon camera

A phone web app that redraws the live camera view as a cartoon. Six styles: Springfield, Anime, Fairy tale, Steamboat 1928, Comic book and Pencil. It tracks faces to draw cartoon eyes, colours skin, hair and clothes separately, and saves pictures and silent clips. All processing happens on the phone.

## Files

- `index.html`: the page and its styling
- `app.js`: camera, photo picker, style row, capture
- `engine.js`: the WebGL2 renderer; each style is one entry in `LOOKS`
- `faces.js`: cartoon eyes, eye enlarging, lips and mouth
- `tracker-worker.js`: runs as two workers, one for faces and one for skin, hair and clothes. The picture never waits for them: `faces.js` lines their results up with the right frame
- `vendor/`: MediaPipe Tasks Vision 0.10.21 and Google's face landmark and selfie multiclass models (Apache 2.0)

## Run it

There is no build step. Serve the folder and open it: `python3 -m http.server 8000`, then http://localhost:8000. Browsers only allow the camera on `localhost` or over HTTPS, so a phone needs an HTTPS address.

## Hosts that refuse model files

Some hosts do not serve `.task` or `.tflite` files. The worker then looks for a base64 copy next to each one. Make them with `for f in vendor/*.task vendor/*.tflite; do base64 -w0 $f > $f.b64.txt; done`.

## Debug report

The Debug button times each drawing step and both models, on the graphics chip and on the processor. On the claude.ai page, Send stores the report in the page's database under `reports`. Camera pictures are only included if ticked. Elsewhere, use Copy text.

## Add a style

Add an entry to `LOOKS` in `engine.js`, then its name to `STYLES` in `app.js`. For drawn eyes, add a `draw_<style>` method in `faces.js`.
