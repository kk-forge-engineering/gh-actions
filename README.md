# GitHub actions

Reusable GitHub workflows and actions. Pin them to the major tag, such as `@v4`. `v3` keeps Release image's `latest` tag and digest references, and `v2` its earlier inputs.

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
      uses: kk-forge-engineering/gh-actions/.github/workflows/ci.yml@v4
      permissions: { contents: read, pull-requests: read }
      secrets: { SONAR_TOKEN: "${{ secrets.SONAR_TOKEN }}" }
  ```

- [Release policy](/.github/workflows/release-policy.yml) checks one artifact against the whole tracked tree. The caller declares its version and changelog paths, tag prefix, and CI workflow filename. An ordinary PR that changes any path outside the two release metadata files needs an Unreleased entry or the explicit `без записи` label. The policy checks both paths of a rename and the old path of a deletion. On the default branch it uses the same path rule to report changes since the last published stable tag.
  Include `labeled` and `unlabeled` among the caller's PR activity types so the policy runs again when the label changes. A caller passes `actions: read` and `contents: read` to the policy job. Require that job in the repo's branch checks. Pass the policy job's `verified-base` output to CI as `verified-release-base`, with the same paths as `release-version-path` and `release-changelog-path`. CI checks its own checkout before reusing tests, lint and SonarQube from that base. A stable release job needs both jobs and runs when CI passes and the policy emits `release: true`. Pass the same changelog path to Release image, and pass `release-version` from the policy job as `approved-version`. A manual dev release continues through full CI.

- [Release image](/.github/workflows/release-image.yml) builds a package's images, pushes them to `dr.kk-forge.com` under the package's version, and publishes a GitHub Release `<tag-prefix>v<version>`. The Release body lists `dr.kk-forge.com/<name>:<version>` for each image. Stable callers following Release policy pass `changelog-path`, which adds the version section as the release notes and refuses a tag on another commit. A tag on the same commit ends the run green without publishing again. Existing callers without a changelog path get a warning for a tag on another commit. When an image's version tag is already in the registry, the run fails, so an image never changes under its version. A private repo builds on the self-hosted runner, a public one on a hosted runner. Each input's meaning is in the workflow's `inputs`. What the inputs leave out:
  - A trial on the server is a dev release, from a caller job that runs on `workflow_dispatch` with `dev: true`.
  - The secret `DOCKER_REGISTRY_TOKEN` is the token of the registry user named after the repo.

  The caller runs it as a second job of its CI, after `ci`, on the default branch:
  ```yaml
    release:
      needs: ci
      if: github.ref == format('refs/heads/{0}', github.event.repository.default_branch)
      uses: kk-forge-engineering/gh-actions/.github/workflows/release-image.yml@v4
      permissions: { contents: write }
      with:
        version-task: version
        images: |
          my-service . Dockerfile
      secrets: { DOCKER_REGISTRY_TOKEN: "${{ secrets.DOCKER_REGISTRY_TOKEN }}" }
  ```

- [Release npm](/.github/workflows/release-npm.yml) publishes a package to npm under the version in its `package.json`, X.Y.Z, then publishes a GitHub Release that links to it. The package sits in the repo root, tagged `v<version>`, or in the folder that the `package-dir` input names, such as `packages/image-viewer`, tagged with its name without the scope, as `image-viewer-v<version>`. So the packages of one repo and its other releases, such as an extension's `web-v<version>`, keep tags apart. A push to the default branch whose version has no tag yet runs the repo's `mise run setup`, then `mise run check` and `mise run pack` from the package's folder, and publishes the tarball. mise takes each task from the nearest `mise.toml` that defines it, so a package in a folder may define its own `check` and `pack` there. When the tag already exists, the run ends green without a release, and warns when the tag points at another commit. When the `tag` job fails after the publish, rerun that run's failed jobs, so the tag lands on the published commit. Until the tag exists, a later run with the same version fails at the publish. The `pack` task installs the dependencies without their scripts, builds, and leaves one tarball from `npm pack` in the package's folder. npm takes the package through Trusted Publishing, with no token, and adds provenance for a public repo. Every job runs on a hosted runner: npm accepts the OIDC token only from one. What the package needs:
  - On npmjs.com, the package's Trusted Publisher for GitHub Actions names the caller's repo, the workflow filename `release.yml`, the environment `production`, and allows `npm publish`. npm checks the calling workflow, not this one.
  - The caller's repo has the environment `production`, whose required reviewers approve each publish and whose deployment branches are the default branch alone. npm checks no branch, so a `release.yml` on another branch could otherwise reach it.
  - The package's publishing access on npmjs.com requires two-factor authentication and disallows tokens.
  - `repository.url` in `package.json` names the caller's repo.

  The caller, `.github/workflows/release.yml`:
  ```yaml
  name: Release
  on:
    push:
      branches: [main]
  jobs:
    release:
      uses: kk-forge-engineering/gh-actions/.github/workflows/release-npm.yml@v4
      permissions: { contents: write, id-token: write }
      # For a package in a folder:
      # with: { package-dir: packages/image-viewer }
  ```

- [Release extension](/.github/workflows/release-extension.yml) builds a browser extension's production zip and publishes it as a GitHub Release `<tag-prefix>v<version>`, `web-v<version>` by default. The zip for the Chrome Web Store comes from Artel's bundle, not from this Release. The workflow releases only a stable Artel iteration: first it asks Artel about the commit and the version in `apps/web/package.json`. Without a stable iteration the run ends green without a release. Once Artel accepts that commit as stable, rerun the run. A missing token, an error or an unexpected answer from Artel fails the run. A push to the default branch whose version is stable and has no tag yet runs the caller's `mise run setup`, then its `zip-task`, and releases the one file that `zip` names. The Release's notes list the pull requests since the last tag of the same prefix. When the tag already exists, the run ends green without a release, and warns when the tag points at another commit. A run that would publish fails unless `version-task` and the zip's `manifest.json` give the version Artel accepted. The build runs on the self-hosted runner for a private repo and on a hosted one for a public repo. The Artel check and the release job always run on a hosted runner. Each input's meaning is in the workflow's `inputs`. What the caller provides:
  - The secret `ARTEL_RELEASE_READ_TOKEN` is the token from "Проверка выпуска расширения" on the project's Обзор tab in Artel. An administrator issues it.
  - `version-task` prints the version of `apps/web/package.json`, X.Y.Z, and nothing else, such as `node -p "require('./package.json').version"` in the extension's folder.
  - `zip-task` builds the production zip, from dependencies `setup` installed, and publishes nothing.

  The caller runs it as a job of its CI, after `ci`, on the default branch:
  ```yaml
    release-extension:
      needs: ci
      if: github.ref == format('refs/heads/{0}', github.event.repository.default_branch)
      uses: kk-forge-engineering/gh-actions/.github/workflows/release-extension.yml@v6
      permissions: { contents: write }
      with:
        version-task: web:version
        zip-task: web:zip
        zip: apps/web/.output/*-chrome.zip
        artel-project: 1
      secrets: { ARTEL_RELEASE_READ_TOKEN: "${{ secrets.ARTEL_RELEASE_READ_TOKEN }}" }
  ```

project-orchestration deploys the references a Release lists ([Release and deploy](https://github.com/kk-forge-engineering/project-orchestration/blob/main/docs/release-and-deploy.md)).

## Actions

- [SonarQube scan](/sonarqube-scan)
- [Artel stable check](/artel-stable-check), which Release extension runs

## Checks

`mise run check` runs the linters and tests in [mise.toml](/mise.toml). The tests run [gate-report.ts](/sonarqube-scan/gate-report.ts) against a fake SonarQube and [check.ts](/artel-stable-check/check.ts) against a fake Artel. They run the apt-packages step of [ci.yml](/.github/workflows/ci.yml) against a fake sudo, the steps of [release-extension.yml](/.github/workflows/release-extension.yml) against a fake mise and a fake gh, and the steps of [release-npm.yml](/.github/workflows/release-npm.yml) against a fake gh. The CI workflow runs `mise run check:ci` on every push to a PR of this repo and to `main`. `mise run setup` installs `tsc` and the Node types.
