# npm 发布指南

[文档索引](./README.md) · [源码开发](https://github.com/Algovate/xhs-mcp/blob/main/docs/DEVELOPMENT.md)

已发布的 npm 版本号不可重复使用。如果 `package.json` 仍显示一个已发布的版本，请先在源码中选定并提交新版本，再打包发布。仓库当前的 `postversion` 会推送分支和标签。下面的版本命令跳过该脚本，方便单独审核版本提交和发布产物。

## 检查代码和版本

在准备好的源码目录运行：

```bash
npm ci
npm test
npm run lint
npm run format:check
npm view xhs-mcp dist-tags --registry=https://registry.npmjs.org
```

需要修改版本时，将 `NEW_VERSION` 设为待发布的版本号，再运行：

```bash
npm version "${NEW_VERSION:?set NEW_VERSION to the release version}" --no-git-tag-version --ignore-scripts
git diff -- package.json package-lock.json
```

在打包前确认源码提交、版本号与计划发布的内容一致，并更新 README 和使用指南中的版本适用范围。

## 打包和验证

`npm pack` 会通过 `prepack` 构建 CLI、验证 MCP 握手和工具列表。构建会清空当前工作目录的 `temp_images/` 图片缓存。把发布包放在临时目录，以便先安装验证再上传同一个文件。

```bash
release_dir=$(mktemp -d)
release_version=$(node -p "require('./package.json').version")
npm pack --pack-destination "$release_dir"
tarball="$release_dir/xhs-mcp-$release_version.tgz"

tar -tf "$tarball"
npm install --prefix "$release_dir/verify" --ignore-scripts "$tarball"
node scripts/verify-package.js "$release_dir/verify/node_modules/xhs-mcp"
```

确认清单只包含运行产物、许可和公开文档。安装验证使用 `--ignore-scripts` 跳过安装时的浏览器下载，仅检查 CLI 和 MCP 协议启动。如需验证实际读取功能，可在测试账号下运行 [只读冒烟检查](https://github.com/Algovate/xhs-mcp/blob/main/tests/README.md)。

## 发布并核对 npm

```bash
npm whoami --registry=https://registry.npmjs.org
npm publish "$tarball" --access public --tag latest --registry=https://registry.npmjs.org
```

如果 `npm whoami` 显示未授权，先执行 `npm login --registry=https://registry.npmjs.org`。npm 可能在发布时另行提示浏览器授权。预发布时使用独立版本号和 `--tag beta`，让 `latest` 继续指向稳定版本。

上传成功后，等待 registry 能查询到新版本，再核对标签和校验值：

```bash
npm view xhs-mcp dist-tags --registry=https://registry.npmjs.org
npm view "xhs-mcp@$release_version" dist.shasum --registry=https://registry.npmjs.org
shasum -a 1 "$tarball"
published_check=$(mktemp -d)
npm install --prefix "$published_check" --ignore-scripts "xhs-mcp@$release_version" \
  --registry=https://registry.npmjs.org
node scripts/verify-package.js "$published_check/node_modules/xhs-mcp"
```

npm 的 `dist.shasum` 应与打包文件一致。稳定版的 `latest` 应指向本次发布版本。最后两条命令从 npmjs 安装指定版本到临时目录，并在安装产物上验证 CLI 和 MCP 握手。
