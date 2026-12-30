# Making an icon set

KeeStore installs icon sets from a `.zip` file: **Settings → Icon Sets → Install Set…**, or **Manage Sets…** in Choose Icon.

## Images alone

Any `.zip` of images works: PNG, JPEG, GIF, WebP, SVG, ICO or BMP. The set is named after the file and each icon after its image (`credit-card.svg` → “Credit card”). The author and the licence show as unknown.

Installing a file with the same name replaces the set. An icon whose image changed is then a new icon.

## With a description

Add a file named `icon-set.json`, at the top of the `.zip` or in its only folder:

```json
{
  "id": "org.example.smart-home",
  "name": "Smart home",
  "version": "1.0",
  "author": "Example author",
  "licence": "CC BY 4.0",
  "icons": [
    { "id": "lamp", "name": "Lamp", "file": "lamp.svg" },
    { "id": "tv", "name": "Television", "file": "images/tv.png" }
  ]
}
```

- `id` (required): letters, digits, `.`, `_` and `-`, 64 at most. Keep it from one version to the next: installing the set again then replaces it.
- `name` (required), `version`, `author`, `licence`: 100 characters at most.
- `icons` (required): `file` is the image's path from the folder of `icon-set.json`. Keep the `id` of each icon from one version to the next: KeeStore makes the icon's KeePass ID from it and the set's, so the same icon used on two computers stays one icon when databases are merged. Without a `name`, the icon is named after its file.

## Limits

- 64 icons and 5 MB per file, 16 MB once unpacked.
- Images of 4096 pixels a side at most. KeeStore keeps each one as a PNG of 64 × 64 pixels at most; square images look best.
