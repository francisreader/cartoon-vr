# Changelog

The version is set in `app.js` (`VERSION`). It shows on the start screen, on the Debug button and in debug reports.

## 0.4.0 (2026-12-25)
- Every style now redraws the whole view: rooms, objects and backgrounds become flat cartoon colours with bold outlines, with or without a face
- Dim or hazy views are brightened to use the full range of light and dark
- The camera fills the screen behind the controls, and there is a full screen button
- Each camera picture is drawn once (0.2.0 drew some twice)

## 0.3.0 (2026-12-25)
- Version number shown in the app and in debug reports

## 0.2.0 (2026-12-25)
- Drawing no longer waits for face tracking, and each frame does less work
- Skin and hair colours stay locked to a moving face
- Debug report

## 0.1.0 (2026-12-25)
- Live camera view in six cartoon styles, cartoon eyes, pictures and silent clips, fps readout
