use super::{FaceWeight, FileFormat, FontRole};

pub(super) struct PresetFont {
    pub(super) id: &'static str,
    pub(super) name: &'static str,
    pub(super) publisher: &'static str,
    pub(super) source: PresetSource,
    pub(super) format: FileFormat,
    pub(super) role: FontRole,
    pub(super) nerd_font: bool,
    pub(super) faces: &'static [PresetFace],
    pub(super) license: PresetFile,
}

pub(super) enum PresetSource {
    Files {
        base: &'static str,
    },
    TarXz {
        url: &'static str,
        bytes: u64,
        sha256: &'static str,
    },
}

pub(super) struct PresetFace {
    pub(super) weight: FaceWeight,
    pub(super) file: PresetFile,
}

pub(super) struct PresetFile {
    pub(super) path: &'static str,
    pub(super) name: &'static str,
    pub(super) bytes: u64,
    pub(super) sha256: &'static str,
}

impl PresetFont {
    pub(super) fn bytes(&self) -> u64 {
        self.faces.iter().map(|face| face.file.bytes).sum()
    }

    pub(super) fn download_bytes(&self) -> u64 {
        match self.source {
            PresetSource::Files { .. } => self.files().map(|file| file.bytes).sum(),
            PresetSource::TarXz { bytes, .. } => bytes,
        }
    }

    /// The verification marker records face hashes in weight order, then the license.
    pub(super) fn files(&self) -> impl Iterator<Item = &PresetFile> {
        self.faces
            .iter()
            .map(|face| &face.file)
            .chain([&self.license])
    }
}

pub(super) fn preset(catalog: &'static [PresetFont], id: &str) -> Option<&'static PresetFont> {
    catalog.iter().find(|preset| preset.id == id)
}

/// The face a file hash names, among the presets.
pub(super) fn preset_face(
    catalog: &'static [PresetFont],
    sha256: &str,
) -> Option<(&'static PresetFont, &'static PresetFace)> {
    catalog.iter().find_map(|preset| {
        preset
            .faces
            .iter()
            .find(|face| face.file.sha256 == sha256)
            .map(|face| (preset, face))
    })
}

/// A code font ships as static Regular and Bold.
macro_rules! code_preset {
    ($id:literal, $name:literal, $nerd_font:literal, $publisher:literal, $source:expr, $format:ident, $regular:expr, $bold:expr, $license:expr $(,)?) => {
        PresetFont {
            id: $id,
            publisher: $publisher,
            source: $source,
            format: FileFormat::$format,
            name: $name,
            role: FontRole::Code,
            nerd_font: $nerd_font,
            faces: &[
                PresetFace {
                    weight: FaceWeight::Fixed { weight: 400 },
                    file: $regular,
                },
                PresetFace {
                    weight: FaceWeight::Fixed { weight: 700 },
                    file: $bold,
                },
            ],
            license: $license,
        }
    };
}

pub(super) const PRESETS: &[PresetFont] = &[
    PresetFont {
        id: "inter",
        name: "Inter",
        publisher: "rsms/inter v4.1",
        source: PresetSource::Files {
            base: "https://raw.githubusercontent.com/rsms/inter/e3a3d4c57d5ecc01453a575621882a384c1995a3/",
        },
        format: FileFormat::Woff2,
        role: FontRole::Interface,
        nerd_font: false,
        faces: &[PresetFace {
            weight: FaceWeight::Range { min: 100, max: 900 },
            file: PresetFile {
                name: "Inter-Variable.woff2",
                path: "docs/font-files/InterVariable.woff2",
                bytes: 352_240,
                sha256: "693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3",
            },
        }],
        license: PresetFile {
            name: "Inter-OFL.txt",
            path: "LICENSE.txt",
            bytes: 4_380,
            sha256: "262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a",
        },
    },
    PresetFont {
        id: "pretendard",
        name: "Pretendard",
        publisher: "orioncactus/pretendard v1.3.9",
        source: PresetSource::Files {
            base: "https://raw.githubusercontent.com/orioncactus/pretendard/5c41199ea0024a9e0b2cb31735265056e5472d76/",
        },
        format: FileFormat::Woff2,
        role: FontRole::Interface,
        nerd_font: false,
        faces: &[PresetFace {
            weight: FaceWeight::Range { min: 45, max: 930 },
            file: PresetFile {
                name: "Pretendard-Variable.woff2",
                path: "packages/pretendard/dist/web/variable/woff2/PretendardVariable.woff2",
                bytes: 2_057_688,
                sha256: "9599f12fd42fc0bce1cd50b47a0c022e108d7aa64dd0d1bb0ed44f3282d900b4",
            },
        }],
        license: PresetFile {
            name: "Pretendard-OFL.txt",
            path: "packages/pretendard/dist/LICENSE.txt",
            bytes: 4_419,
            sha256: "b04538c9abec39a3db75108cf0af0fd9c77032fe8aa2cf38345b4d250e98e38e",
        },
    },
    code_preset!(
        "d2-coding",
        "D2 Coding",
        false,
        "naver/d2-coding-font 9d6f055",
        PresetSource::Files {
            base: "https://raw.githubusercontent.com/naver/d2-coding-font/9d6f0559691ebe670a23fbf7b72a8dc42362f1fb/"
        },
        Woff2,
        PresetFile {
            name: "D2Coding-Regular.woff2",
            path: "site/fonts/D2Coding-Regular.woff2",
            bytes: 1_492_912,
            sha256: "49a1a380c1079bc74950acf6152cbfc4fd69101813e18127e1be45bd8bb15063",
        },
        PresetFile {
            name: "D2Coding-Bold.woff2",
            path: "site/fonts/D2Coding-Bold.woff2",
            bytes: 1_586_796,
            sha256: "7e03de7314d7a2d5a8a275531c760902c71494ac1c7d1fde0dab4f2f318f0ca0",
        },
        PresetFile {
            name: "D2Coding-OFL.txt",
            path: "OFL.txt",
            bytes: 4_511,
            sha256: "1807e8dec4d65f474cbf9be39f5e2254ecb81702babc320749e272ea66ffcc69",
        },
    ),
    code_preset!(
        "0xproto",
        "0xProto",
        false,
        "0xType/0xProto 2.502",
        PresetSource::Files {
            base: "https://raw.githubusercontent.com/0xType/0xProto/c182d637eae222fd8fd3a17db9376274a6a956cd/"
        },
        Woff2,
        PresetFile {
            name: "0xProto-Regular.woff2",
            path: "fonts/0xProto-Regular.woff2",
            bytes: 56_992,
            sha256: "8fcccc7334a3e4c11d974c162c33a4ca8a1ea7cbca35d1ae0507f30832388ada",
        },
        PresetFile {
            name: "0xProto-Bold.woff2",
            path: "fonts/0xProto-Bold.woff2",
            bytes: 56_216,
            sha256: "00c156d463f505c724e5c355d591f45d9ed48ce0e8af944d7ad4539a92eee438",
        },
        PresetFile {
            name: "0xProto-OFL.txt",
            path: "LICENSE",
            bytes: 4_311,
            sha256: "8841e59e78081f4cb6ec51ad5bc698751b85ae14ee24f0f16bc9f9de07e4b90e",
        },
    ),
    code_preset!(
        "geist-mono",
        "Geist Mono",
        false,
        "vercel/geist-font v1.7.2",
        PresetSource::Files {
            base: "https://raw.githubusercontent.com/vercel/geist-font/a73329da8fc62afc917f796555202e4997f79b7c/"
        },
        Woff2,
        PresetFile {
            name: "GeistMono-Regular.woff2",
            path: "fonts/GeistMono/webfonts/GeistMono-Regular.woff2",
            bytes: 50_764,
            sha256: "67b27e8a75395c074cc23656acf208ccd69e674da4cad2c7d6dfa254272ad7e8",
        },
        PresetFile {
            name: "GeistMono-Bold.woff2",
            path: "fonts/GeistMono/webfonts/GeistMono-Bold.woff2",
            bytes: 52_092,
            sha256: "66aee6a854ffe909989732a13e8e1d7402c69fee78f3df45ec2281a8a1943fa0",
        },
        PresetFile {
            name: "GeistMono-OFL.txt",
            path: "OFL.txt",
            bytes: 4_383,
            sha256: "c683bfbcc7e087f5d37a54ef628f10387c451a83ddc459b151403a164ac46c90",
        },
    ),
    code_preset!(
        "ibm-plex-mono",
        "IBM Plex Mono",
        false,
        "IBM/plex 2.5.0",
        PresetSource::Files {
            base: "https://raw.githubusercontent.com/IBM/plex/2f9ba1b25957d958db71a849e85d72e3ecfb845a/"
        },
        Woff2,
        PresetFile {
            name: "IBMPlexMono-Regular.woff2",
            path: "packages/plex-mono/fonts/complete/woff2/IBMPlexMono-Regular.woff2",
            bytes: 49_248,
            sha256: "ba204497f16b6d334cee9d1e963a831b73e3a56e1d6300a8489d18df7214b350",
        },
        PresetFile {
            name: "IBMPlexMono-Bold.woff2",
            path: "packages/plex-mono/fonts/complete/woff2/IBMPlexMono-Bold.woff2",
            bytes: 50_380,
            sha256: "ea576f38d05cc44cca48c45314984beb8cc1d2b886f58e1dce99f15dc344eb1d",
        },
        PresetFile {
            name: "IBMPlexMono-OFL.txt",
            path: "packages/plex-mono/LICENSE.txt",
            bytes: 4_456,
            sha256: "7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da",
        },
    ),
    code_preset!(
        "jetbrains-mono",
        "JetBrains Mono",
        false,
        "JetBrains/JetBrainsMono v2.304",
        PresetSource::Files {
            base: "https://raw.githubusercontent.com/JetBrains/JetBrainsMono/cd5227bd1f61dff3bbd6c814ceaf7ffd95e947d9/"
        },
        Woff2,
        PresetFile {
            name: "JetBrainsMono-Regular.woff2",
            path: "fonts/webfonts/JetBrainsMono-Regular.woff2",
            bytes: 92_164,
            sha256: "a9cb1cd82332b23a47e3a1239d25d13c86d16c4220695e34b243effa999f45f2",
        },
        PresetFile {
            name: "JetBrainsMono-Bold.woff2",
            path: "fonts/webfonts/JetBrainsMono-Bold.woff2",
            bytes: 94_588,
            sha256: "c503cc5ec5f8b2c7666b7ecda1adf44bd45f2e6579b2eba0fc292150416588a2",
        },
        PresetFile {
            name: "JetBrainsMono-OFL.txt",
            path: "OFL.txt",
            bytes: 4_399,
            sha256: "30f0c136e3c88e422d0791acd97238870f9054a9729bc34cf2ff0d4ed8cac4ad",
        },
    ),
    code_preset!(
        "monaspace-neon",
        "Monaspace Neon",
        false,
        "githubnext/monaspace v1.400",
        PresetSource::Files {
            base: "https://raw.githubusercontent.com/githubnext/monaspace/f31794b6e9e65698a062262e2f826f679dcb7070/"
        },
        Woff2,
        PresetFile {
            name: "MonaspaceNeon-Regular.woff2",
            path: "fonts/Web Fonts/Static Web Fonts/Monaspace Neon/MonaspaceNeon-Regular.woff2",
            bytes: 199_508,
            sha256: "6b6980f24d115e98e96b1a5d06a5a7fe6454de9b216d479a7e6923c0456a5f41",
        },
        PresetFile {
            name: "MonaspaceNeon-Bold.woff2",
            path: "fonts/Web Fonts/Static Web Fonts/Monaspace Neon/MonaspaceNeon-Bold.woff2",
            bytes: 201_400,
            sha256: "37f1c50c462e51d871d52c36b190628e94c379c7157e07e04e1e2f943f07f54f",
        },
        PresetFile {
            name: "MonaspaceNeon-OFL.txt",
            path: "LICENSE",
            bytes: 4_479,
            sha256: "0e84e5f7dd6f05e74a00f2fb828ca43e489d954f5509ff0fa439ea18c0d35fe9",
        },
    ),
    code_preset!(
        "d2-koding-ligature-nerd-font",
        "D2KodingLigature Nerd Font",
        true,
        "ryanoasis/nerd-fonts v3.5.1",
        PresetSource::TarXz {
            url: "https://github.com/ryanoasis/nerd-fonts/releases/download/v3.5.1/D2Coding.tar.xz",
            bytes: 5_351_588,
            sha256: "acdc66f5df6e64a7e1d41f89930b163da5345cf45f7dd08e41a98da255002c95"
        },
        Truetype,
        PresetFile {
            name: "D2KodingLigatureNerdFontMono-Regular.ttf",
            path: "D2KodingLigatureNerdFontMono-Regular.ttf",
            bytes: 6_553_296,
            sha256: "7cb0d9ff115ce2de495cfc42768781268652d99548be26f43a9c14f9e566c485",
        },
        PresetFile {
            name: "D2KodingLigatureNerdFontMono-Bold.ttf",
            path: "D2KodingLigatureNerdFontMono-Bold.ttf",
            bytes: 6_771_448,
            sha256: "a6635d892bed813bda81427c1859dd766c502894baf82113dae6454deb8735d5",
        },
        PresetFile {
            name: "D2KodingLigatureNerdFont-OFL.txt",
            path: "OFL.txt",
            bytes: 4_511,
            sha256: "1807e8dec4d65f474cbf9be39f5e2254ecb81702babc320749e272ea66ffcc69",
        },
    ),
    code_preset!(
        "0xproto-nerd-font",
        "0xProto Nerd Font",
        true,
        "ryanoasis/nerd-fonts v3.5.1",
        PresetSource::TarXz {
            url: "https://github.com/ryanoasis/nerd-fonts/releases/download/v3.5.1/0xProto.tar.xz",
            bytes: 2_275_004,
            sha256: "3f2d36e4fa8b3af2f97b14b57c5b0f57f4c1bda5a59533fb913a9ff3344db7ce"
        },
        Truetype,
        PresetFile {
            name: "0xProtoNerdFontMono-Regular.ttf",
            path: "0xProtoNerdFontMono-Regular.ttf",
            bytes: 2_520_116,
            sha256: "9d8f521c75a8aa804a942baa3f6438cbfd311d12d59251af955aa75f51b8e135",
        },
        PresetFile {
            name: "0xProtoNerdFontMono-Bold.ttf",
            path: "0xProtoNerdFontMono-Bold.ttf",
            bytes: 2_518_844,
            sha256: "77d1c2a6fd7d50686b9896fa476cb759bd9e5644998a959161e18068ae15b642",
        },
        PresetFile {
            name: "0xProtoNerdFont-OFL.txt",
            path: "LICENSE",
            bytes: 4_372,
            sha256: "348627711a66246603d5d24fea093ef7f20cd6d5d5bfe5ad5814739331fe958b",
        },
    ),
    code_preset!(
        "blex-mono-nerd-font",
        "BlexMono Nerd Font",
        true,
        "ryanoasis/nerd-fonts v3.5.1",
        PresetSource::Files {
            base: "https://raw.githubusercontent.com/ryanoasis/nerd-fonts/b894ea7803af6aade63d60a4381e006098ec9c4d/"
        },
        Truetype,
        PresetFile {
            name: "BlexMonoNerdFontMono-Regular.ttf",
            path: "patched-fonts/IBMPlexMono/BlexMonoNerdFontMono-Regular.ttf",
            bytes: 2_456_564,
            sha256: "9f8fe62fc71c7463677fb8dc6e47fe77aa470649383be0731706f746468b61eb",
        },
        PresetFile {
            name: "BlexMonoNerdFontMono-Bold.ttf",
            path: "patched-fonts/IBMPlexMono/BlexMonoNerdFontMono-Bold.ttf",
            bytes: 2_458_472,
            sha256: "0f0b5fc5970a8272bfa3a97e4aae465dd91b4da0faa76662635bc7bd1b91731d",
        },
        PresetFile {
            name: "BlexMonoNerdFont-OFL.txt",
            path: "patched-fonts/IBMPlexMono/LICENSE.txt",
            bytes: 4_360,
            sha256: "91c25c350d3cac39da2736d74f7ba37ef648f5237a4e330a240615bc8d8c4360",
        },
    ),
    code_preset!(
        "jetbrains-mono-nerd-font",
        "JetBrainsMono Nerd Font",
        true,
        "ryanoasis/nerd-fonts v3.5.1",
        PresetSource::Files {
            base: "https://raw.githubusercontent.com/ryanoasis/nerd-fonts/b894ea7803af6aade63d60a4381e006098ec9c4d/"
        },
        Truetype,
        PresetFile {
            name: "JetBrainsMonoNerdFontMono-Regular.ttf",
            path: "patched-fonts/JetBrainsMono/Ligatures/JetBrainsMonoNerdFontMono-Regular.ttf",
            bytes: 2_573_248,
            sha256: "f2a5ea6cfab397445ffab00c0370927b66d61e560a05db5db271b42006381c1a",
        },
        PresetFile {
            name: "JetBrainsMonoNerdFontMono-Bold.ttf",
            path: "patched-fonts/JetBrainsMono/Ligatures/JetBrainsMonoNerdFontMono-Bold.ttf",
            bytes: 2_577_016,
            sha256: "bfcf9a917276ffc058867d87cbc8a5b2f1ab0f4b710e9170dc02763ccb80bd4b",
        },
        PresetFile {
            name: "JetBrainsMonoNerdFont-OFL.txt",
            path: "patched-fonts/JetBrainsMono/Ligatures/OFL.txt",
            bytes: 4_399,
            sha256: "30f0c136e3c88e422d0791acd97238870f9054a9729bc34cf2ff0d4ed8cac4ad",
        },
    ),
    code_preset!(
        "monaspice-ne-nerd-font",
        "MonaspiceNe Nerd Font",
        true,
        "ryanoasis/nerd-fonts v3.5.1",
        PresetSource::TarXz {
            url: "https://github.com/ryanoasis/nerd-fonts/releases/download/v3.5.1/Monaspace.tar.xz",
            bytes: 19_257_096,
            sha256: "7cdb44b7cd3855a231641b3cc4cf38f434d615d12e1c475eb86232868c667dc0"
        },
        Opentype,
        PresetFile {
            name: "MonaspiceNeNerdFontMono-Regular.otf",
            path: "MonaspiceNeNerdFontMono-Regular.otf",
            bytes: 2_763_032,
            sha256: "052c899680aec112098999cba87958d5e15d643c79eae79fa853b0af43b8d2d7",
        },
        PresetFile {
            name: "MonaspiceNeNerdFontMono-Bold.otf",
            path: "MonaspiceNeNerdFontMono-Bold.otf",
            bytes: 2_763_216,
            sha256: "5ae3341267b78f722e1337fd14cd6a095bfbcd5d7bc0cb11d99ec06e3f563b90",
        },
        PresetFile {
            name: "MonaspiceNeNerdFont-OFL.txt",
            path: "LICENSE",
            bytes: 4_479,
            sha256: "0e84e5f7dd6f05e74a00f2fb828ca43e489d954f5509ff0fa439ea18c0d35fe9",
        },
    ),
];

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn each_preset_draws_every_weight_its_role_uses() {
        let mut ids = HashSet::new();
        for preset in PRESETS {
            assert!(ids.insert(preset.id), "{} appears twice", preset.id);
            match preset.role {
                FontRole::Interface => {
                    assert!(
                        matches!(preset.faces, [face] if face.weight.covers_interface_weights()),
                        "{} needs one variable face covering 400 to 700",
                        preset.id
                    );
                }
                FontRole::Code => {
                    let weights: Vec<_> = preset.faces.iter().map(|face| face.weight).collect();
                    assert_eq!(
                        weights,
                        [
                            FaceWeight::Fixed { weight: 400 },
                            FaceWeight::Fixed { weight: 700 }
                        ],
                        "{} needs Regular and Bold",
                        preset.id
                    );
                }
            }
        }
    }

    #[test]
    fn finds_a_face_by_its_hash() {
        let (font, face) = preset_face(
            PRESETS,
            "c503cc5ec5f8b2c7666b7ecda1adf44bd45f2e6579b2eba0fc292150416588a2",
        )
        .unwrap();
        assert_eq!(font.id, "jetbrains-mono");
        assert_eq!(face.weight, FaceWeight::Fixed { weight: 700 });
        assert!(preset_face(PRESETS, "not-a-hash").is_none());
        assert!(preset(PRESETS, "jetbrains-mono").is_some());
        assert!(preset(PRESETS, "intel-one-mono").is_none());
    }
}
