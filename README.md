# Winder

A phone app for a watch collection, styled as a watch winder with an openworked movement.

- Take a photo or pick one from the library; Claude identifies the watch and you confirm it.
- Each photo is centered, sized and straightened to match the others. Claude finds the watch in the picture and the app does the rest; the original is kept, and you can adjust it by hand by tapping a photo.
- Claude then searches the web for full specifications, the new price and the resale price, with links to its sources.
- A chat bubble on each watch lets you tell Claude what you know, to correct the identification or fill in details. Nothing changes until you accept it.
- Track the date acquired and how long you've owned it, price paid, serial number, box and papers, servicing, and days worn.
- Keep several collections, one per person for example. Tap the collection's name at the top to switch, add or rename.
- Sort by date acquired, value, brand or longest unworn. Separate lists for Collection, Wishlist and Sold.

It is a plain website with no server. Prices are estimates, not appraisals.

## Put it online with GitHub Pages

1. On GitHub, open this repository and go to **Settings → Pages**.
2. Under **Source** choose **Deploy from a branch**, then branch **main** and folder **/ (root)**, and press **Save**.
3. After a minute or two the page shows the address, like `https://YOUR-NAME.github.io/watch-winder/`.

Free GitHub accounts need the repository to be public for Pages. Only the app's code is public. Your watches, photos and key are never in it. The optional backup goes to a second, **private** repository.

## Set it up on your phone

1. Open the address in Safari (iPhone) or Chrome (Android).
2. Add it to your home screen, then open it from there. On iPhone, tap Share → Add to Home Screen. Do this *before* adding watches: the home screen app keeps its own separate collection.
3. In the [Claude Console](https://platform.claude.com/), add some credit, set a monthly spending limit, and create an API key just for this app.
4. In Winder, open **Settings** (the screw, top right), paste the key and save it.

## Where things are kept

- Watches, photos and the key are stored on the phone. If you connect a private GitHub repository in Settings, photos and watch details are also backed up there. The app refuses to back up to a public one. Without it, everything is on the phone only. Clearing the browser's data or deleting the app erases them, so use **Settings → Save a backup** regularly.
- When you identify a watch or tidy its photos, the photos go to Claude, with location data removed. For prices, only the brand, model, reference and nickname are sent. Saved serial numbers, prices paid, dates and notes are not sent. Anything you type in the chat is sent to Claude, so leave out what you'd rather keep private.
- Never put the key in the code or in this repository.

## Working on it

```bash
npm start
```

Then open http://localhost:8787. `npm test` runs the tests. After updating the Claude library with `npm install`, `npm run vendor` rebuilds the copy in `vendor/`.

| File | What it does |
|---|---|
| `js/app.js` | The screens |
| `js/ai.js` | Identification, specifications and prices |
| `js/github.js` | Backup to a private GitHub repository |
| `js/store.js` | Saving on the phone, backup and restore |
| `js/framing.js` | Centering, sizing and straightening photos |
| `js/art.js` | The bezel and movement drawings |
| `js/format.js` | Money, dates, sorting |
