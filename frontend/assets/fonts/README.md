# Fonts

The app bundles Geist Sans for the interface and GeistMono Nerd Font for code.
Each includes its release's SIL Open Font License in this directory.

## Downloadable presets

The [host catalog](../../../caffold/src/app/fonts/preset_catalog.rs) records
each preset's upstream project and version, immutable source revision or
release archive, face and license paths, byte lengths and SHA-256 digests.

The host downloads individual WOFF2 files for the eight standard presets.
BlexMono and JetBrainsMono Nerd Font use the project's individual TTF files.
D2KodingLigature, 0xProto Nerd Font and MonaspiceNe use the Regular and Bold
Mono faces and license from their family's Nerd Fonts release tar.xz.
The host serves TTF and OTF faces with gzip to browsers that accept it.

To update a pin, fetch the upstream files and license, check their format,
weights and coverage, and record their lengths and digests in the catalog.
For an archive, pin both the compressed artifact and its selected members.
Keep local file names stable when the upstream bytes are identical. Run
`npm run test:font-presets` in `frontend/` to install the catalog on an isolated
host and check Nerd Font glyphs in Chromium.

## Geist Sans

[`vercel/geist-font`](https://github.com/vercel/geist-font) release `v1.7.2`,
`geist-font-v1.7.2.zip`, file `Geist/webfonts/Geist[wght].woff2`. Weight axis
`100-900`. `GeistSans-OFL.txt` is the release's `OFL.txt`, the same text Geist
Mono carries.

- `GeistSans-Variable.woff2`: `a369fcf5628ea2aa4e1b9e2ec6a5b3624e365bda588e1f0f2f12b564f728fbb8`

## GeistMono Nerd Font

[Nerd Fonts v3.5.1](https://github.com/ryanoasis/nerd-fonts/releases/tag/v3.5.1),
`GeistMono.tar.xz`, Geist Mono `1.700`. The bundled Regular and Bold faces were
converted from OTF to WOFF2 with fontTools 4.66.1 and Brotli 1.2.0.
`GeistMonoNerdFont-OFL.txt` is the archive's `LICENSE`.

- `GeistMono.tar.xz`: `d3ba4a7418cde16963fda0caa4f7ae866c509e0a864ec21e393455e1906e070c`
- `GeistMonoNerdFontMono-Regular.otf`: `ac1fd18ba4cf7c2d0e58af2765f7c913f88c0f43b49f7b6609f9572755112756`
- `GeistMonoNerdFontMono-Bold.otf`: `f1f3dc81e89f6c8cf4b5b0153eb380e80d5e21a880437025364e3dfba2ae946d`
- `GeistMonoNerdFontMono-Regular.woff2`: `785d45d48a45dbe4706a74b08a8b7fd9021906d5b7adc21d09074e9ae9658eee`
- `GeistMonoNerdFontMono-Bold.woff2`: `76bb1db93c90f0b5ad7e0c0f4a0a2199eb402367db7d19b2c142bf7910c56f02`

### Icon credits

The Nerd Fonts release credits the following icon sets in the archive README.

| Icon set name          | upstream                                              | version         | license     |
|------------------------|-------------------------------------------------------|-----------------|-------------|
| Codicons               | https://github.com/microsoft/vscode-codicons          | 0.0.45          | CC BY 4.0   |
| Devicons               | https://github.com/devicons/devicon                   | 2.17.0          | MIT         |
| extraglyphs            | https://github.com/source-foundry/Hack                | -               | MIT         |
| Font Awesome           | https://github.com/FortAwesome/Font-Awesome           | 6.5.1           | CC BY 4.0   |
| Font Awesome Extension | https://github.com/AndreLZGava/font-awesome-extension | 0.0.3           | MIT         |
| Font Logos             | https://github.com/lukas-w/font-logos                 | 1.3.0           | unlicensed  |
| MaterialDesign         | https://github.com/Templarian/MaterialDesign-Font     | Oct 6, 2022     | Apache 2.0  |
| Octicons               | https://github.com/primer/octicons                    | 18.3.0          | MIT         |
| Seti and original      | https://github.com/jesseweed/seti-ui                  | 0.8.1           | MIT         |
| Pomicons               | https://github.com/gabrielelana/pomicons              | 1.001           | OFL 1.1 RFN |
| Powerline Extra        | https://github.com/ryanoasis/powerline-extra-symbols  | 1.200           | MIT         |
| Powerline Symbols      | https://github.com/powerline/powerline                | 1.000 (ca 2013) | MIT         |
| Power Symbols IEC      | https://github.com/jloughry/Unicode                   | Feb 2015        | MIT         |
| Weather Icons          | https://github.com/erikflowers/weather-icons          | 2.0.10 (1.100)  | OFL 1.1     |
