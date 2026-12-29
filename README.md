# GitHub actions

Reusable GitHub workflows and actions. Pin them to the major tag, `@v6`. `v4` has no Release policy. `v3` keeps Release image's `latest` tag and digest references, and `v2` its earlier inputs.

## Workflows

- [CI](/.github/workflows/ci.yml) installs a repo's tools from `mise.toml`, runs `mise run setup` and `mise run check:ci`, then [SonarQube scan](/sonarqube-scan) when the repo has a `sonar-project.properties`, even after a red `check:ci`. Such a repo's `check:ci` writes the coverage reports its `sonar-project.properties` names in `*reportPaths` and `*ReportPaths` keys, each a plain repo-relative file path. Its caller passes `SONAR_TOKEN`. The scan runs at the end of the `ci` job, on the reports and files `check:ci` and `setup` left there, so CI and the scan share one runner and pass no artifacts. Only the token check and the scan read the token, but `setup` and `check:ci` run before the scan in the same job and could reach it. That is accepted: each repo's token is its own, with Scan and Browse on that repo's SonarQube project alone. The `sonar` job reports the scan as the `ci / sonar` check. It reads only the `ci` job's outputs, so it runs on a hosted runner, for a private repo too, at about one billed minute a run. Rerunning `sonar` alone repeats its old result, so a scan rerun, say after marking a false positive in SonarQube, reruns every job. The `ci` job caches the Go modules, the Go build cache, golangci-lint's cache and the npm downloads, keyed on every `go.sum` and `package-lock.json`. Only a run on the default branch saves the Go caches, so a PR's copy never pushes the default branch's out of the repo's 10 GB. It sets `GOFLAGS=-count=1`, so every test still runs. The `ci` job stops after 60 minutes, so a run that hangs frees its runner. A private repo's `ci` job runs on the self-hosted runner. A public repo, or a PR whose head is outside the repo, runs on a hosted runner. The workflow reads the visibility from the event's repository, so call it from `push`, `pull_request` or `workflow_dispatch`. The caller runs it on a push to `main` and on a PR's `opened`, `synchronize` and `reopened`, as below, so each push to a PR runs it once, as that PR's SonarQube analysis. A manual run on a branch with an open PR is analysed as that PR too. A PR whose head is outside the repo gets no secrets, so it skips the scan. A repo whose tools build against system libraries names their Ubuntu packages in the `apt-packages` input, separated by spaces or lines, each by its exact Debian name. CI puts them in before the tools, together with `libatomic1`, which Node's binary needs, and `dirmngr`, which the scan needs. It caches apt's indexes and downloads, keyed on the list and renewed each week, and saves them only on the default branch. A run that finds them reaches no apt mirror, and a new package in the list needs no other change. The caller:
  ```yaml
  name: CI
  on:
    push:
      branches: [main]
    pull_request:
      types: [opened, synchronize, reopened]
  jobs:
    ci:
      uses: kk-forge-engineering/gh-actions/.github/workflows/ci.yml@v6
      permissions: { contents: read, pull-requests: read }
      secrets: { SONAR_TOKEN: "${{ secrets.SONAR_TOKEN }}" }
  ```

- [Release policy](/.github/workflows/release-policy.yml) checks one independently released artifact per call. Declare its changelog, version source, tag prefix and CI workflow filename. An ordinary PR that changes a build input needs a new Unreleased entry for each affected release or the explicit `без записи` label. Both paths of a rename and the old path of a deletion count. Move pending entries into a dated section in a separate release PR and update the comparison links. On the default branch the summary compares inputs with the latest published stable tag. See [release inputs](#release-inputs).
  Include `labeled` and `unlabeled` among the caller's PR activity types so the policy runs again when the label changes. A caller passes `actions: read` and `contents: read` to the policy job. Require that job in the repo's branch checks. Pass the policy job's `verified-base` output to CI as `verified-release-base`, with the same paths as `release-version-path` and `release-changelog-path`. CI checks its own checkout before reusing tests, lint and SonarQube from that base. A stable release job needs both jobs and runs only when both succeed and `needs.release-policy.outputs.release == 'true'`. Pass the same changelog path to Release image, and pass `release-version` from the policy job as `approved-version`. A manual dev release continues through full CI.

- [Release image](/.github/workflows/release-image.yml) builds a package's images, pushes them to `dr.kk-forge.com` under the package's version, and publishes a GitHub Release `<tag-prefix>v<version>`. The Release body lists `dr.kk-forge.com/<name>:<version>` for each image. For a stable release, `changelog-path` adds the `## [X.Y.Z]` section as release notes. When the caller passes `approved-version`, the stable version must match it and the workflow fails if the Git tag points to another commit. Omitting `approved-version` skips the Release policy version comparison. In that case, if the Git tag points to another commit, the workflow warns and skips the release, even with `changelog-path`. An existing image tag stays unchanged. If the workflow finds the image tag in the registry, it fails unless a stable run with `changelog-path` can reuse the image from the same commit. If the Git tag points to the same commit, development runs and stable runs without `changelog-path` succeed without publishing again. For a stable run with `changelog-path`, the workflow checks the GitHub Release if the tag points to the same commit. If the GitHub Release is missing, the run verifies every image and publishes the GitHub Release. If the GitHub Release is a prerelease, the run fails. If the GitHub Release is already published as stable, the run succeeds without publishing again. A private repo builds on the self-hosted runner, a public one on a hosted runner. Each input's meaning is in the workflow's `inputs`. What the inputs leave out:
  - A trial on the server is a dev release, from a caller job that runs on `workflow_dispatch` with `dev: true`.
  - The secret `DOCKER_REGISTRY_TOKEN` is the token of the registry user named after the repo.

  The caller runs it as a second job of its CI, after `ci`, on the default branch:
  ```yaml
    release:
      needs: ci
      if: github.ref == format('refs/heads/{0}', github.event.repository.default_branch)
      uses: kk-forge-engineering/gh-actions/.github/workflows/release-image.yml@v6
      permissions: { contents: write }
      with:
        version-task: version
        changelog-path: CHANGELOG.md
        images: |
          my-service . Dockerfile
      secrets: { DOCKER_REGISTRY_TOKEN: "${{ secrets.DOCKER_REGISTRY_TOKEN }}" }
  ```

- [Release npm](/.github/workflows/release-npm.yml) publishes a package to npm under the version in its `package.json`, X.Y.Z, then publishes a GitHub Release with the `## [X.Y.Z]` section from the package folder's `CHANGELOG.md`, followed by the npm link. The package sits in the repo root, tagged `v<version>`, or in the folder that the `package-dir` input names, such as `packages/image-viewer`, tagged with its name without the scope, as `image-viewer-v<version>`. So the packages of one repo and its other releases, such as a server's `backend-v<version>`, keep tags apart. A push to the default branch whose version has no tag yet checks for that section before running the repo's `mise run setup`, then `mise run check` and `mise run pack` from the package's folder, and publishes the tarball. mise takes each task from the nearest `mise.toml` that defines it, so a package in a folder may define its own `check` and `pack` there. When the tag already exists, the run ends green without a release, and warns when the tag points at another commit. When the `tag` job fails after the publish, rerun that run's failed jobs, so the tag lands on the published commit. Until the tag exists, a later run with the same version fails at the publish. The `pack` task installs the dependencies without their scripts, builds, and leaves one tarball from `npm pack` in the package's folder. npm takes the package through Trusted Publishing, with no token, and adds provenance for a public repo. Every job runs on a hosted runner: npm accepts the OIDC token only from one. What the package needs:
  - Keep `## [Unreleased]` in `CHANGELOG.md` beside `package.json`. In the release PR, move the entries to `## [X.Y.Z] - date`. A missing file or empty or missing version section stops the run before publishing.
  - On npmjs.com, the package's Trusted Publisher for GitHub Actions names the caller's repo, the workflow filename `release.yml`, the environment `production`, and allows `npm publish`. npm checks the calling workflow, not this one.
  - The caller's repo has the environment `production`, whose required reviewers approve each publish and whose deployment branches are the default branch alone. npm checks no branch, so a `release.yml` on another branch could otherwise reach it.
  - The package's publishing access on npmjs.com requires two-factor authentication and disallows tokens.
  - `repository.url` in `package.json` names the caller's repo.

  Save the caller as `.github/workflows/release.yml`.
  ```yaml
  name: Release
  on:
    push:
      branches: [main]
  jobs:
    release:
      uses: kk-forge-engineering/gh-actions/.github/workflows/release-npm.yml@v6
      permissions: { contents: write, id-token: write }
      # For a package in a folder:
      # with: { package-dir: packages/image-viewer }
  ```

project-orchestration deploys the references a Release lists ([Release and deploy](https://github.com/kk-forge-engineering/project-orchestration/blob/main/docs/release-and-deploy.md)).

## Release inputs

This repository has [one history](CHANGELOG.md) for its workflows and actions. The inputs below describe the implementation on main. Before adopting them, check that the pinned major contains the new action and workflow.

Pass `version-path` for a plain VERSION file or an npm package.json. Keep changes to the adjacent package-lock.json limited to its root version fields. Package changes run full CI. For tag-only projects omit the path and put the next version in the first dated changelog heading. No action creates a tag in this check.

Without `input-map`, every path outside the release metadata counts. To scope the check, pass the path of a JSON file such as [.github/release-inputs.json](.github/release-inputs.json). Each key names an artifact or internal dependency. File names match exactly. Directory prefixes end in a slash. Exclusions apply to their own node only.

```json
{
  "web": {"paths":["apps/web/"], "changelog":"apps/web/CHANGELOG.md", "dependsOn":["editor"]},
  "desktop": {"paths":["apps/desktop/"], "changelog":"apps/desktop/CHANGELOG.md", "dependsOn":["editor"]},
  "editor": {"paths":["packages/editor/"], "dependsOn":["geometry"]},
  "geometry": {"paths":["packages/geometry/"], "exclude":["packages/geometry/tests/"]}
}
```

Call the policy once for each declared changelog using the same map and the matching `changelog-path`. A geometry change in this example needs entries for web and desktop. Link both from the root CHANGELOG.md with relative Markdown links. Declare new apps and packages in the map when adding their manifests. Internal libraries reach their consumers through `dependsOn`.

## Actions

- [SonarQube scan](/sonarqube-scan)

### [Check extension IDs](/extension-id)

Run this action after building the final Chrome Web Store ZIPs and before handing those same files to Artel. Use a clean, separate trusted job on Ubuntu with /usr/bin/unzip (Info-ZIP). The action runs on Node 24. Its tests use /usr/bin/zip to create synthetic archives. Download only the ZIP artifacts. Never run PR code or pass secrets to this job. It reads only the archive directory and the root manifest into memory. It makes no API calls.

- `directory` is a flat directory containing only the submission ZIPs, separate from the outer Artel publication bundle. Use simple file names starting with an ASCII letter, digit or underscore and containing only those characters, dots and hyphens.
- `channels` is a JSON array. A trusted caller must supply the complete set of extension channels for this submission, with each channel’s current `cws_item_id` from Artel and its expected ZIP names. Never derive the expected ID or file list from the build being checked. Keep Artel credentials out of the build job. An example with synthetic IDs follows.

```json
[
  {"cws_item_id":"abcdefghijklmnopabcdefghijklmnop","zips":["a.zip","a-localized.zip"]},
  {"cws_item_id":"ponmlkjihgfedcbaponmlkjihgfedcba","zips":["b.zip"]}
]
```

Each ZIP must have one root `manifest.json` with a base64 DER public key. The action derives the Chrome ID from the first 16 bytes of its SHA-256 digest. A mismatch, missing or extra file, duplicate assignment or missing store ID fails the check. A pre-store development ID (`own_extension_id`) cannot authorize a submission, even during a key transition. The caller must verify the channel data is current and prevent replacement of the checked files before submission.

## Checks

`mise run check` runs the linters and tests in [mise.toml](/mise.toml). The tests run [gate-report.ts](/sonarqube-scan/gate-report.ts) against a fake SonarQube, and steps of the workflows against fake commands, such as `gh` and `docker`. The CI workflow runs `mise run check:ci` on every push to a PR of this repo and to `main`. This check runs Oxlint and requires at least 80% line coverage and 80% branch coverage. `mise run setup` installs Oxlint, `tsc` and the Node types.
