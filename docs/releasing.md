# Releasing

Every version goes to two places: the Visual Studio Marketplace, and [Open VSX](https://open-vsx.org), which Cursor, Windsurf and VSCodium use.

## Once: Visual Studio Marketplace

Done for 1.0.0.

1. Make the GitHub repository public. The README screenshots load from it, so they stay broken on the Marketplace page until then.
2. Open https://marketplace.visualstudio.com/manage and choose the publisher `semindra-labs`.
3. Choose **Trusted Publishing**, then **Create**, and enter:
   - **Policy name**: `Release workflow`
   - **Repository owner**: `semindra-labs`
   - **Repository**: the repository name, without the owner
   - **Workflow**: `publish.yml`
   - **Environment**: leave empty

The extension's name and ID can't be given to another extension later, not even after this one is removed. Be sure of both first.

## Once: Open VSX

Open VSX accepts the workflow only for an extension that is already there, so the first version is uploaded by hand.

1. Sign in at https://open-vsx.org and open **Settings**, then **Extensions**. Choose **Publish extension** and upload the `.vsix` from the latest GitHub release.
2. Open **Trusted Publishers** and add one for `semindra-labs.config-studio-for-claude-code`:
   - **Provider**: GitHub Actions
   - **Organization or user name**: `semindra-labs`
   - **Repository name**: `config-studio-for-claude-code`
   - **Workflow filename**: `publish.yml`
   - **Environment name**: leave empty

## Each release

1. Change `version` in `package.json`, run `npm install` to update `package-lock.json`, and add the version to `CHANGELOG.md`.
2. Commit, push, and wait until the **Test** workflow passes.
3. Push a tag with the same version:

   ```
   git tag v1.0.0
   git push origin v1.0.0
   ```

The **Publish** workflow tests and packages it, publishes the same package to both places, and attaches it to a GitHub release.

## When publishing fails

Open the run in the **Actions** tab and choose **Re-run jobs**, then **Re-run failed jobs**. A place that already has the version isn't touched.

- **"The token could not be exchanged for the specified publisher"** (Marketplace): this happened with 1.0.0 although the policy was right, and the same commit was accepted later. Check the policy, wait a while and run it again.
- **"No trusted publisher matches the presented token"** (Open VSX): the trusted publisher is missing or doesn't match the values above.
- **It keeps failing:** upload the `.vsix` by hand on the site that refused it. The package is in the run, under **Artifacts**.
