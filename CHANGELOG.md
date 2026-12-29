# Changelog

The workflows and actions share one release cycle. This log follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).
Dates come from annotated version tags. The lightweight tag `v4.5.0` has no recorded tag date.

## [Unreleased]

### Added

- Check each submission ZIP against its Artel channel’s Chrome Web Store ID with the new `extension-id` action.
- Pass `input-map` to Release policy to check each independently released part of a monorepo. Declare shared code and dependencies so changes to transitive build inputs reach every affected part.
- Release policy accepts `package.json` as `version-path`. Omit `version-path` for projects versioned only by tags.
- Release policy checks links from the root changelog index to the individual changelogs.

### Changed

- Release policy runs the metadata checks in a Node.js 24 action.

### Changes already on the moving major tag

The [`v6` snapshot at 86a113a](https://github.com/kk-forge-engineering/gh-actions/compare/v6.0.1...86a113a03ad7a6415adbeb9bee5c0d1d9c55abbb) includes these changes after `v6.0.1`.

- **Breaking.** Release extension and the Artel stability check were removed. Remove calls to `release-extension.yml` and take the Chrome Web Store zip from Artel's publication bundle.
- **Breaking.** Release npm requires a nonempty `## [X.Y.Z]` section in `CHANGELOG.md` beside the package's `package.json`. Add the section before publishing a new version.
- Release image accepts `changelog-path` without `approved-version`. If the Git tag belongs to another commit, this mode warns and skips the release.

## [6.0.1] - 2026-12-24

### Fixed

- The Release extension summary no longer directs users to upload the GitHub Release zip to the Chrome Web Store.

## [6.0.0] - 2026-12-24

### Changed

- **Breaking.** Release extension checks the version and commit against a stable Artel iteration before building. Callers of this version must pass `artel-project` and `ARTEL_RELEASE_READ_TOKEN`.

## [5.0.0] - 2026-12-03

### Changed

- **Breaking.** Release policy checks the whole tracked tree. Remove `artifact-pathspecs` from callers. Changes outside the version and changelog files require an Unreleased entry or the `без записи` label.

## [4.8.0] - 2026-12-03

### Added

- Release policy checks separate release PRs and reports unreleased changes. CI can reuse a verified base for metadata changes. Release image can check the approved version and publish changelog notes.

## [4.7.0] - 2026-11-25

### Added

- Release npm accepts `package-dir` for packages with independent tags in one repository.

## [4.6.0] - 2026-11-24

### Changed

- CI caches apt indexes and downloads, saves Go caches only on the default branch and limits the CI job to one hour.

## [4.5.0]

### Added

- Release extension builds a production zip and attaches it to a GitHub Release.

## [4.4.0] - 2026-11-22

### Changed

- CI caches Go modules, builds, lint results and npm downloads. The SonarQube scan runs in the CI job. Rerun all jobs to repeat a scan.

## [4.3.1] - 2026-11-17

### Changed

- CI retains the artifacts for the SonarQube scan for one day.

## [4.3.0] - 2026-11-15

### Added

- CI accepts Ubuntu packages through `apt-packages` and installs them before the tools.

## [4.2.2] - 2026-11-14

### Fixed

- mise can install newly released tool versions without waiting for a minimum release age.

## [4.2.1] - 2026-11-11

### Changed

- Hosted jobs use Ubuntu 26.04. CI refreshes the mise tool cache daily.

## [4.2.0] - 2026-11-10

### Added

- Release npm publishes packages through npm Trusted Publishing.

## [4.1.0] - 2026-11-10

### Added

- CI reports SonarQube results in a separate job and runs external pull requests on hosted runners.

## [4.0.0] - 2026-11-08

### Changed

- **Breaking.** Release image stops updating `latest`. Deploy the versioned image reference in the GitHub Release. Update consumers that expect a digest in the release notes.
- CI supports pull request analysis and reports failed SonarQube quality gate conditions.

## [3.0.0] - 2026-11-01

### Changed

- **Breaking.** Release image can publish several images together. Pass `images`, `version-task` and `DOCKER_REGISTRY_TOKEN`. Set `tag-prefix` for independently versioned parts.

### Removed

- **Breaking.** Deploy image was removed. Run deployments from project-orchestration.

## [2.1.1] - 2026-10-28

### Fixed

- CI installs `dirmngr` when the runner lacks it for the SonarQube scan.

## [2.1.0] - 2026-10-27

### Changed

- CI also runs the SonarQube scan after a failed `check:ci`.

## [2.0.0] - 2026-10-27

### Changed

- **Breaking.** Switch from `sonar.yml` to `ci.yml`. Define the `setup` and `check:ci` mise tasks in the caller. Move dependency installation from the removed npm and Bun prepare actions into `setup`.

## [1.0.2] - 2026-10-27

### Fixed

- Deploy image reports a missing deployment key.

## [1.0.1] - 2026-10-27

### Fixed

- Registry login uses the calling repository's name as the username.

## [1.0.0] - 2026-10-27

### Added

- Shared SonarQube, image release and deployment workflows, plus SonarQube scan, npm and Bun actions.

[Unreleased]: https://github.com/kk-forge-engineering/gh-actions/compare/v6.0.1...HEAD
[6.0.1]: https://github.com/kk-forge-engineering/gh-actions/compare/v6.0.0...v6.0.1
[6.0.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v5.0.0...v6.0.0
[5.0.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.8.0...v5.0.0
[4.8.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.7.0...v4.8.0
[4.7.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.6.0...v4.7.0
[4.6.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.5.0...v4.6.0
[4.5.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.4.0...v4.5.0
[4.4.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.3.1...v4.4.0
[4.3.1]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.3.0...v4.3.1
[4.3.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.2.2...v4.3.0
[4.2.2]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.2.1...v4.2.2
[4.2.1]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.2.0...v4.2.1
[4.2.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.1.0...v4.2.0
[4.1.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v4.0.0...v4.1.0
[4.0.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v3.0.0...v4.0.0
[3.0.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v2.1.1...v3.0.0
[2.1.1]: https://github.com/kk-forge-engineering/gh-actions/compare/v2.1.0...v2.1.1
[2.1.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v2.0.0...v2.1.0
[2.0.0]: https://github.com/kk-forge-engineering/gh-actions/compare/v1.0.2...v2.0.0
[1.0.2]: https://github.com/kk-forge-engineering/gh-actions/compare/v1.0.1...v1.0.2
[1.0.1]: https://github.com/kk-forge-engineering/gh-actions/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/kk-forge-engineering/gh-actions/tree/v1.0.0
