# TrialTab extracted brand assets

Source: the user-approved TrialTab gavel-T design board. All icons/lettering are raster-derived from the chosen image; these are PNG/ICO cuts, NOT native vector masters. The standalone horizontal layout was assembled from the original extracted icon and wordmark.

## Production assets
- trialtab-icon-dark-512.png: master black rounded-square icon with white gavel T; exterior corners transparent.
- trialtab-icon-dark-256.png: smaller production icon.
- trialtab-icon-light-256.png: the light alternate icon cropped from the design board (low-resolution reference, not preferred for the tiny favicon).
- trialtab-icon-16.png, trialtab-icon-32.png, trialtab-icon-48.png, trialtab-icon-64.png, trialtab-icon-180.png: raster variants derived from the master.
- trialtab-apple-touch-icon-180.png: 180px touch icon.
- trialtab-favicon.ico: combined 16/32/48/64 .ico file.
- trialtab-wordmark-transparent.png: TrialTab black/blue wordmark, with transparent background.
- trialtab-tagline-transparent.png: original tagline on transparent background.
- trialtab-tagline-white.png: original tagline on white background.
- trialtab-lockup-horizontal-transparent.png: header/nav logo (icon plus wordmark) on transparent background.
- trialtab-lockup-vertical-white.png: full vertical logo + wordmark + tagline, cropped from approved image.
- trialtab-navbar-reference.png: contextual screenshot-style use example only; DO NOT use as production logo.

## Installation target in Next.js repo
Unzip these into `public/branding/`. Recommended:
- use `/branding/trialtab-lockup-horizontal-transparent.png` in navbar or header;
- use `/branding/trialtab-wordmark-transparent.png` when space is limited;
- copy `trialtab-favicon.ico` to `app/favicon.ico`, `trialtab-icon-512` or `trialtab-icon-256` to `app/icon.png`, and `trialtab-apple-touch-icon-180.png` to `app/apple-icon.png`, checking existing metadata files to avoid duplicate icons;
- use the vertical lockup for welcome / branded marketing locations;
- preserve tournament-specific NUMT names, data, and backend cryptographic names.

NOTE: `/mnt/data/` paths are ChatGPT sandbox paths and are NOT directly available in the user's Mac repository. Download ZIP first, then unzip into the local repo.
