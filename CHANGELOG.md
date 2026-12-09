# Changelog

## [0.1.7](https://github.com/knowttl/hybrid-axi/compare/v0.1.6...v0.1.7) (2026-12-09)


### Features

* add test:selective command with shared-file fallback ([#42](https://github.com/knowttl/hybrid-axi/issues/42)) ([c3ab162](https://github.com/knowttl/hybrid-axi/commit/c3ab1620a1ca1f62d1e10113596bc041fc8ffa9a))


### Bug Fixes

* retired-gate guard flags the gate name after a dot ([#48](https://github.com/knowttl/hybrid-axi/issues/48)) ([6e3981d](https://github.com/knowttl/hybrid-axi/commit/6e3981dc1d719c7482c3de0a17772e1369dfde1b))

## [0.1.6](https://github.com/knowttl/hybrid-axi/compare/v0.1.5...v0.1.6) (2026-12-01)


### Features

* add raw API passthrough writes ([#40](https://github.com/knowttl/hybrid-axi/issues/40)) ([f1a6c36](https://github.com/knowttl/hybrid-axi/commit/f1a6c361cb7ae1b5c0182231ac73db82c2e8e1a1))

## [0.1.5](https://github.com/knowttl/hybrid-axi/compare/v0.1.4...v0.1.5) (2026-10-31)


### Features

* add bounded report batches and report and quick-scan waits ([#34](https://github.com/knowttl/hybrid-axi/issues/34)) ([79f1767](https://github.com/knowttl/hybrid-axi/commit/79f1767da7ee136c45f73914a958e03299443580))


### Bug Fixes

* restore live startup and improve CLI identity and diagnostics ([#32](https://github.com/knowttl/hybrid-axi/issues/32)) ([fa8c7a7](https://github.com/knowttl/hybrid-axi/commit/fa8c7a7db8d6f1c5cd822bb7f4145c0fa88643d4))

## [0.1.4](https://github.com/knowttl/hybrid-axi/compare/v0.1.3...v0.1.4) (2026-10-30)


### Bug Fixes

* preserve safe diagnostics for malformed upstream responses ([#28](https://github.com/knowttl/hybrid-axi/issues/28)) ([ff0b9de](https://github.com/knowttl/hybrid-axi/commit/ff0b9debb5ec95eab75379274dc935ef3874e023))

## [0.1.3](https://github.com/knowttl/hybrid-axi/compare/v0.1.2...v0.1.3) (2026-10-28)


### Bug Fixes

* provide compact investigation guidance in agent skill ([#26](https://github.com/knowttl/hybrid-axi/issues/26)) ([29f0d5e](https://github.com/knowttl/hybrid-axi/commit/29f0d5e467f40736a95914e62f7ad021b5a16f18))

## [0.1.2](https://github.com/knowttl/hybrid-axi/compare/v0.1.1...v0.1.2) (2026-10-27)


### Bug Fixes

* allow publishing existing releases through manual dispatch ([#18](https://github.com/knowttl/hybrid-axi/issues/18)) ([57bc532](https://github.com/knowttl/hybrid-axi/commit/57bc532013d8ed4080f5260b5462298be83538b5))
* improve doctor probes, search completeness and API path hints ([#20](https://github.com/knowttl/hybrid-axi/issues/20)) ([589e3fe](https://github.com/knowttl/hybrid-axi/commit/589e3fe3950651ef4e4edb1a31ab35f18c0ebc73))

## [0.1.1](https://github.com/knowttl/hybrid-axi/compare/v0.1.0...v0.1.1) (2026-10-23)


### Features

* add agent integrations and release documentation ([#11](https://github.com/knowttl/hybrid-axi/issues/11)) ([6a20f03](https://github.com/knowttl/hybrid-axi/commit/6a20f03ea245095875352dfe4ee442d4363bad98))
* add doctor and quota commands with bounded HTTPS transport ([#4](https://github.com/knowttl/hybrid-axi/issues/4)) ([1af614c](https://github.com/knowttl/hybrid-axi/commit/1af614ce6c15b4c3e7ce544de2e13d4e7cb761fe))
* add experimental Labs hunting commands ([#10](https://github.com/knowttl/hybrid-axi/issues/10)) ([0bee4cc](https://github.com/knowttl/hybrid-axi/commit/0bee4cc3725b52acd0720bea6a576965223967d1))
* add guarded malware artifact downloads ([#8](https://github.com/knowttl/hybrid-axi/issues/8)) ([b1a55d5](https://github.com/knowttl/hybrid-axi/commit/b1a55d5cbf36547dcbf1f9febbc252c791f9e47e))
* add guarded submissions and quick-scan commands ([#9](https://github.com/knowttl/hybrid-axi/issues/9)) ([d920480](https://github.com/knowttl/hybrid-axi/commit/d920480719b7aecc7776642815b122e5b2e2df5f))
* add hash lookups and experimental Labs search ([#5](https://github.com/knowttl/hybrid-axi/issues/5)) ([833da98](https://github.com/knowttl/hybrid-axi/commit/833da985f0c1011fffaa5a8a12740f2d287aab09))
* add hybrid-axi CLI scaffold and offline validation ([#2](https://github.com/knowttl/hybrid-axi/issues/2)) ([09317f2](https://github.com/knowttl/hybrid-axi/commit/09317f2801900e273f55270225ac36b92b344289))
* add local credential profiles and setup commands ([#3](https://github.com/knowttl/hybrid-axi/issues/3)) ([990e438](https://github.com/knowttl/hybrid-axi/commit/990e43846df549c98223889d4f5a239d3aa4ec35))
* add report downloads, feeds and reviewed API reads ([#7](https://github.com/knowttl/hybrid-axi/issues/7)) ([b60af0d](https://github.com/knowttl/hybrid-axi/commit/b60af0de4bf2c7ef023878f022dc5535b3060bd6))
* add shared guarded write coordinator ([#6](https://github.com/knowttl/hybrid-axi/issues/6)) ([a49f438](https://github.com/knowttl/hybrid-axi/commit/a49f438e7a4be20e54ddc37457d24e3e7709aeaa))


### Bug Fixes

* accept live API response shapes and expose validation errors ([#13](https://github.com/knowttl/hybrid-axi/issues/13)) ([b05ecd0](https://github.com/knowttl/hybrid-axi/commit/b05ecd03d7a3fe80059813edff8d41eaf810789a))
* accept reviewed api get paths without a leading slash ([#16](https://github.com/knowttl/hybrid-axi/issues/16)) ([f198bee](https://github.com/knowttl/hybrid-axi/commit/f198beef66ac94e1caba5e499456f6fecf28abbf))
* expose YARA identity changes and clarify match consumption ([#15](https://github.com/knowttl/hybrid-axi/issues/15)) ([be4ec9b](https://github.com/knowttl/hybrid-axi/commit/be4ec9b050c3f7576319afeda2f463ea2696fbd2))
* hide local status metadata and limit hash result rows ([#17](https://github.com/knowttl/hybrid-axi/issues/17)) ([a0ea6d5](https://github.com/knowttl/hybrid-axi/commit/a0ea6d59b1bfc346f2da213b4a11ff3cf697d314))
* validate YARA identifier length before requests ([#14](https://github.com/knowttl/hybrid-axi/issues/14)) ([34e0b0c](https://github.com/knowttl/hybrid-axi/commit/34e0b0c335d101058380d1b6510b46572b1bdb60))
