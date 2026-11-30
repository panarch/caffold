use super::{FaceWeight, FontRole};

/// Where caffold.dev publishes the files below, from `website/docs/assets/fonts/presets/`.
pub(super) const PRESET_BASE_URL: &str = "https://caffold.dev/assets/fonts/presets/";

pub(super) struct PresetFont {
    pub(super) id: &'static str,
    pub(super) name: &'static str,
    pub(super) role: FontRole,
    pub(super) nerd_font: bool,
    pub(super) faces: &'static [PresetFace],
    pub(super) license: PresetFile,
}

pub(super) struct PresetFace {
    pub(super) weight: FaceWeight,
    pub(super) file: PresetFile,
}

pub(super) struct PresetFile {
    pub(super) name: &'static str,
    pub(super) bytes: u64,
    pub(super) sha256: &'static str,
}

impl PresetFont {
    pub(super) fn bytes(&self) -> u64 {
        self.faces.iter().map(|face| face.file.bytes).sum()
    }

    /// The face files, then the license, in the order they are downloaded.
    pub(super) fn files(&self) -> impl Iterator<Item = &PresetFile> {
        self.faces
            .iter()
            .map(|face| &face.file)
            .chain([&self.license])
    }
}

pub(super) fn preset(id: &str) -> Option<&'static PresetFont> {
    PRESETS.iter().find(|preset| preset.id == id)
}

/// The face a file hash names, among the presets.
pub(super) fn preset_face(sha256: &str) -> Option<(&'static PresetFont, &'static PresetFace)> {
    PRESETS.iter().find_map(|preset| {
        preset
            .faces
            .iter()
            .find(|face| face.file.sha256 == sha256)
            .map(|face| (preset, face))
    })
}

/// A code font ships as static Regular and Bold.
macro_rules! code_preset {
    ($id:literal, $name:literal, $nerd_font:literal, $regular:expr, $bold:expr, $license:expr $(,)?) => {
        PresetFont {
            id: $id,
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
        role: FontRole::Interface,
        nerd_font: false,
        faces: &[PresetFace {
            weight: FaceWeight::Range { min: 100, max: 900 },
            file: PresetFile {
                name: "Inter-Variable.woff2",
                bytes: 352_240,
                sha256: "693b77d4f32ee9b8bfc995589b5fad5e99adf2832738661f5402f9978429a8e3",
            },
        }],
        license: PresetFile {
            name: "Inter-OFL.txt",
            bytes: 4_380,
            sha256: "262481e844521b326f5ecd053e59b98c8b2da78c8ee1bdbb6e8174305e54935a",
        },
    },
    PresetFont {
        id: "pretendard",
        name: "Pretendard",
        role: FontRole::Interface,
        nerd_font: false,
        faces: &[PresetFace {
            weight: FaceWeight::Range { min: 45, max: 930 },
            file: PresetFile {
                name: "Pretendard-Variable.woff2",
                bytes: 2_057_688,
                sha256: "9599f12fd42fc0bce1cd50b47a0c022e108d7aa64dd0d1bb0ed44f3282d900b4",
            },
        }],
        license: PresetFile {
            name: "Pretendard-OFL.txt",
            bytes: 4_419,
            sha256: "b04538c9abec39a3db75108cf0af0fd9c77032fe8aa2cf38345b4d250e98e38e",
        },
    },
    code_preset!(
        "d2-coding",
        "D2 Coding",
        false,
        PresetFile {
            name: "D2Coding-Regular.woff2",
            bytes: 1_492_912,
            sha256: "49a1a380c1079bc74950acf6152cbfc4fd69101813e18127e1be45bd8bb15063",
        },
        PresetFile {
            name: "D2Coding-Bold.woff2",
            bytes: 1_586_796,
            sha256: "7e03de7314d7a2d5a8a275531c760902c71494ac1c7d1fde0dab4f2f318f0ca0",
        },
        PresetFile {
            name: "D2Coding-OFL.txt",
            bytes: 4_511,
            sha256: "1807e8dec4d65f474cbf9be39f5e2254ecb81702babc320749e272ea66ffcc69",
        },
    ),
    code_preset!(
        "0xproto",
        "0xProto",
        false,
        PresetFile {
            name: "0xProto-Regular.woff2",
            bytes: 56_992,
            sha256: "8fcccc7334a3e4c11d974c162c33a4ca8a1ea7cbca35d1ae0507f30832388ada",
        },
        PresetFile {
            name: "0xProto-Bold.woff2",
            bytes: 56_216,
            sha256: "00c156d463f505c724e5c355d591f45d9ed48ce0e8af944d7ad4539a92eee438",
        },
        PresetFile {
            name: "0xProto-OFL.txt",
            bytes: 4_311,
            sha256: "8841e59e78081f4cb6ec51ad5bc698751b85ae14ee24f0f16bc9f9de07e4b90e",
        },
    ),
    code_preset!(
        "geist-mono",
        "Geist Mono",
        false,
        PresetFile {
            name: "GeistMono-Regular.woff2",
            bytes: 50_356,
            sha256: "e4507fb4fb5f832fbbb6c06aea4206274ba3083007f23fa8cbc0e87a10acf95b",
        },
        PresetFile {
            name: "GeistMono-Bold.woff2",
            bytes: 51_836,
            sha256: "c1287452c531c82457793da41dd5512af95d01fbc851c8b928203f9ca4967279",
        },
        PresetFile {
            name: "GeistMono-OFL.txt",
            bytes: 4_383,
            sha256: "c683bfbcc7e087f5d37a54ef628f10387c451a83ddc459b151403a164ac46c90",
        },
    ),
    code_preset!(
        "ibm-plex-mono",
        "IBM Plex Mono",
        false,
        PresetFile {
            name: "IBMPlexMono-Regular.woff2",
            bytes: 49_248,
            sha256: "ba204497f16b6d334cee9d1e963a831b73e3a56e1d6300a8489d18df7214b350",
        },
        PresetFile {
            name: "IBMPlexMono-Bold.woff2",
            bytes: 50_380,
            sha256: "ea576f38d05cc44cca48c45314984beb8cc1d2b886f58e1dce99f15dc344eb1d",
        },
        PresetFile {
            name: "IBMPlexMono-OFL.txt",
            bytes: 4_456,
            sha256: "7e6b2818edbd8f6a01ae80641cc8f16a51080d08fb4e532be3a0b6f74adb07da",
        },
    ),
    code_preset!(
        "jetbrains-mono",
        "JetBrains Mono",
        false,
        PresetFile {
            name: "JetBrainsMono-Regular.woff2",
            bytes: 92_164,
            sha256: "a9cb1cd82332b23a47e3a1239d25d13c86d16c4220695e34b243effa999f45f2",
        },
        PresetFile {
            name: "JetBrainsMono-Bold.woff2",
            bytes: 94_588,
            sha256: "c503cc5ec5f8b2c7666b7ecda1adf44bd45f2e6579b2eba0fc292150416588a2",
        },
        PresetFile {
            name: "JetBrainsMono-OFL.txt",
            bytes: 4_399,
            sha256: "30f0c136e3c88e422d0791acd97238870f9054a9729bc34cf2ff0d4ed8cac4ad",
        },
    ),
    code_preset!(
        "monaspace-neon",
        "Monaspace Neon",
        false,
        PresetFile {
            name: "MonaspaceNeon-Regular.woff2",
            bytes: 199_508,
            sha256: "6b6980f24d115e98e96b1a5d06a5a7fe6454de9b216d479a7e6923c0456a5f41",
        },
        PresetFile {
            name: "MonaspaceNeon-Bold.woff2",
            bytes: 201_400,
            sha256: "37f1c50c462e51d871d52c36b190628e94c379c7157e07e04e1e2f943f07f54f",
        },
        PresetFile {
            name: "MonaspaceNeon-OFL.txt",
            bytes: 4_479,
            sha256: "0e84e5f7dd6f05e74a00f2fb828ca43e489d954f5509ff0fa439ea18c0d35fe9",
        },
    ),
    code_preset!(
        "d2-koding-ligature-nerd-font",
        "D2KodingLigature Nerd Font",
        true,
        PresetFile {
            name: "D2KodingLigatureNerdFontMono-Regular.woff2",
            bytes: 2_459_120,
            sha256: "753c9fa25e5fd246ac893c3e772f32349aacd0f67d8c4a6104db20b4403e8c83",
        },
        PresetFile {
            name: "D2KodingLigatureNerdFontMono-Bold.woff2",
            bytes: 2_545_496,
            sha256: "45a61da3c213b0c9b7314ce1f7e1ad7b065d00e287e28ca50f2526cd5b59410a",
        },
        PresetFile {
            name: "D2KodingLigatureNerdFont-OFL.txt",
            bytes: 4_511,
            sha256: "1807e8dec4d65f474cbf9be39f5e2254ecb81702babc320749e272ea66ffcc69",
        },
    ),
    code_preset!(
        "0xproto-nerd-font",
        "0xProto Nerd Font",
        true,
        PresetFile {
            name: "0xProtoNerdFontMono-Regular.woff2",
            bytes: 1_059_620,
            sha256: "c7d5993a91fb659ab4bdb482e1ed9ab843001ebad3f82d9cb820dd5601efe476",
        },
        PresetFile {
            name: "0xProtoNerdFontMono-Bold.woff2",
            bytes: 1_060_660,
            sha256: "e235bb9aefb6dfd693c6cc9c828defc5619e1cd4c8fabf4411ecb4678e961b53",
        },
        PresetFile {
            name: "0xProtoNerdFont-OFL.txt",
            bytes: 4_372,
            sha256: "348627711a66246603d5d24fea093ef7f20cd6d5d5bfe5ad5814739331fe958b",
        },
    ),
    code_preset!(
        "blex-mono-nerd-font",
        "BlexMono Nerd Font",
        true,
        PresetFile {
            name: "BlexMonoNerdFontMono-Regular.woff2",
            bytes: 1_040_268,
            sha256: "ec18b00ba10137c18cce3c029565234cdc20cdba136c18122dee5244ad7adeab",
        },
        PresetFile {
            name: "BlexMonoNerdFontMono-Bold.woff2",
            bytes: 1_041_824,
            sha256: "8aebdda4acdef08562ffe23ae1851528740b8462711e3bf7b4b72f98b4386622",
        },
        PresetFile {
            name: "BlexMonoNerdFont-OFL.txt",
            bytes: 4_360,
            sha256: "91c25c350d3cac39da2736d74f7ba37ef648f5237a4e330a240615bc8d8c4360",
        },
    ),
    code_preset!(
        "jetbrains-mono-nerd-font",
        "JetBrainsMono Nerd Font",
        true,
        PresetFile {
            name: "JetBrainsMonoNerdFontMono-Regular.woff2",
            bytes: 1_083_072,
            sha256: "2b777374f6ba42c46919fb5f8bb1f607ccff116bf54d44c7a453ebeb70b794a8",
        },
        PresetFile {
            name: "JetBrainsMonoNerdFontMono-Bold.woff2",
            bytes: 1_084_684,
            sha256: "8369916519fcedd4c60e19dcc5b9bb58301e186dda83c56768d8937951da353d",
        },
        PresetFile {
            name: "JetBrainsMonoNerdFont-OFL.txt",
            bytes: 4_399,
            sha256: "30f0c136e3c88e422d0791acd97238870f9054a9729bc34cf2ff0d4ed8cac4ad",
        },
    ),
    code_preset!(
        "monaspice-ne-nerd-font",
        "MonaspiceNe Nerd Font",
        true,
        PresetFile {
            name: "MonaspiceNeNerdFontMono-Regular.woff2",
            bytes: 1_507_920,
            sha256: "7996204d3e4bbab256e1902d0154bcb3783adc83e41b3004747622cbbd976ff7",
        },
        PresetFile {
            name: "MonaspiceNeNerdFontMono-Bold.woff2",
            bytes: 1_508_116,
            sha256: "270f7b0a252acef24b15157204e95f43c2906c6dc71c4bd5a626cfe97709a027",
        },
        PresetFile {
            name: "MonaspiceNeNerdFont-OFL.txt",
            bytes: 4_479,
            sha256: "0e84e5f7dd6f05e74a00f2fb828ca43e489d954f5509ff0fa439ea18c0d35fe9",
        },
    ),
];

#[cfg(test)]
mod tests {
    use std::{collections::HashSet, fs, path::PathBuf};

    use sha2::{Digest, Sha256};

    use super::*;

    fn published_directory() -> PathBuf {
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../website/docs/assets/fonts/presets")
    }

    #[test]
    fn caffold_dev_publishes_every_pinned_file() {
        let directory = published_directory();
        for preset in PRESETS {
            for file in preset.files() {
                let bytes = fs::read(directory.join(file.name)).unwrap_or_else(|error| {
                    panic!("{} is not published for {}: {error}", file.name, preset.id)
                });
                assert_eq!(bytes.len() as u64, file.bytes, "{} size", file.name);
                assert_eq!(
                    format!("{:x}", Sha256::digest(&bytes)),
                    file.sha256,
                    "{} SHA-256",
                    file.name
                );
            }
        }
    }

    #[test]
    fn publishes_nothing_the_catalog_does_not_name() {
        let named: HashSet<&str> = PRESETS
            .iter()
            .flat_map(|preset| preset.files().map(|file| file.name))
            .collect();
        for entry in fs::read_dir(published_directory()).unwrap() {
            let name = entry.unwrap().file_name().into_string().unwrap();
            assert!(
                named.contains(name.as_str()),
                "{name} is not in the catalog"
            );
        }
    }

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
        let (font, face) =
            preset_face("c503cc5ec5f8b2c7666b7ecda1adf44bd45f2e6579b2eba0fc292150416588a2")
                .unwrap();
        assert_eq!(font.id, "jetbrains-mono");
        assert_eq!(face.weight, FaceWeight::Fixed { weight: 700 });
        assert!(preset_face("not-a-hash").is_none());
        assert!(preset("jetbrains-mono").is_some());
        assert!(preset("intel-one-mono").is_none());
    }
}
