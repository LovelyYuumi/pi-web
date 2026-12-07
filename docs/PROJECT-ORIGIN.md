# Pi Studio 项目来源与品牌使用

Pi Studio 由 Yuumi（GitHub 账号 LovelyYuumi）发起。可追溯的开发历史始于 2026 年 12 月 2 日。官方源代码和发行渠道如下。

- [最早的仓库提交](https://github.com/LovelyYuumi/pi-web/commit/c191dc637297bd28f403917938ded1b02b324d3b)
- [官方仓库与提交历史](https://github.com/LovelyYuumi/pi-web)
- [官方版本、发布说明与下载](https://github.com/LovelyYuumi/pi-web/releases)

## 代码与署名

Pi Studio 按 [MIT 许可证](../LICENSE) 发布。欢迎修改、分叉和再分发。在复制或分发软件的全部或实质部分时，请随附原版权和许可声明。修改者可以为自己的原创贡献署名。第三方组件、素材与贡献的权利按各自适用的条款确定。

## 项目名称与图标

欢迎使用「基于 Pi Studio」等准确表述说明来源。发布独立维护的衍生版本时，请清楚标示其维护者与下载地址。未经授权，请勿以原作者或官方项目的身份发布、暗示官方背书，或使用户误认你的版本来自官方仓库。此说明不改变 MIT 对代码的授权。品牌合作请通过 GitHub 联系 [LovelyYuumi](https://github.com/LovelyYuumi)。

## 验证发行包

从 v0.15.0 开始，GitHub Release 提供发行包、SHA256SUMS 和由发布工作流生成的构建来源证明。下载后可用 GitHub CLI 核对其来源。把文件名换成所下载的版本。

```sh
gh attestation verify pi-web-0.15.0.tgz --repo LovelyYuumi/pi-web --signer-workflow LovelyYuumi/pi-web/.github/workflows/release.yml
```

证明会将文件摘要关联到仓库、构建工作流和提交。保留发布说明、源代码和原始设计记录，可进一步追溯开发过程。

权利人自行办理中国软件著作权登记时，可使用[登记准备清单](COPYRIGHT-REGISTRATION.zh-CN.md)。

## Project identity and verification

Yuumi (LovelyYuumi) founded Pi Studio. The repository and releases linked above are the official channels. The MIT copyright and permission notices accompany copies or substantial portions. Forks may identify their own authors and describe their relationship to Pi Studio. Please clearly identify independently maintained releases and avoid suggesting official authorship or endorsement without authorization. The MIT grant and third-party licenses continue to apply. Use the command above to verify the provenance of an official release archive.
