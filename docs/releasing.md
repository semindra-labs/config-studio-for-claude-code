# Releasing

## Once, before the first release

1. Make the GitHub repository public. The README screenshots load from it, so they stay broken on the Marketplace page until then.
2. Open https://marketplace.visualstudio.com/manage and choose the publisher `semindra-labs`.
3. Choose **Trusted Publishing**, then **Create**, and enter:
   - **Policy name**: `Release workflow`
   - **Repository owner**: `semindra-labs`
   - **Repository**: the repository name, without the owner
   - **Workflow**: `publish.yml`
   - **Environment**: leave empty

The extension's name and ID can't be given to another extension later, not even after this one is removed. Be sure of both first.

The Marketplace documentation doesn't say whether this works for the very first version of a new extension. If the workflow is refused, choose **New extension** on the same page and upload the `.vsix` by hand. The workflow can publish the versions after that.

## Each release

1. Change `version` in `package.json`, run `npm install` to update `package-lock.json`, and add the version to `CHANGELOG.md`.
2. Commit, push, and wait until the **Test** workflow passes.
3. Push a tag with the same version:

   ```
   git tag v1.0.0
   git push origin v1.0.0
   ```

The **Publish** workflow then tests, packages and publishes it, and attaches the package to a GitHub release.
