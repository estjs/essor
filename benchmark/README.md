# 性能验证

以下命令均从仓库根目录运行。首次运行前按根目录 [README](../README_CN.md) 安装依赖并构建工作区。

## 1. 微基准

| 命令 | 测量内容 |
| --- | --- |
| `pnpm run bench` | [模板基准](../packages/template/bench/template.bench.ts)测量 `<For>` 创建、替换 1,000 行、交换两行、删除一行、清空列表，以及 `renderToString` 渲染 1,000 行的吞吐量。 |
| `pnpm run bench:signals` | [Signals 配对基准](../scripts/bench/signals-paired.ts)在相同负载下比较基线提交与工作区。用 `pnpm run bench:signals --baseline <commit>` 指定本地提交。 |

## 2. 体积门禁

`pnpm run test:bundle-size` 使用 [bundle-size.ts](../scripts/bench/bundle-size.ts) 打包 `counter`、`todo` 与 `signal-only`，超过基线 103%（向上取整）即失败。先运行 `pnpm run build`。

## 3. 浏览器框架对比（js-framework-benchmark）

目录结构已精简，仅保留上游 keyed 对照实现与报告工具：

```text
benchmark/
├── essor/                 # Essor keyed 测试实现（注入上游框架目录）
├── shared.mjs             # 共享常量、官方基准权重、配色与工具函数
├── run-upstream.mjs       # 拉取/锁定上游、打包注入、校验 isKeyed、执行跑分（支持 --resume）
├── generate-report.mjs    # 生成简化报告（JSON / MD / 交互 HTML）与 3 张 2x PNG 对比图
└── results/               # 生成产物（.gitignore 已忽略）
```

默认仅对比主流 keyed 框架：`essor-keyed`、`vanillajs`、`solid`、`svelte`、`vue`、`preact-hooks`、`react-hooks`。

```bash
node benchmark/run-upstream.mjs --help
node benchmark/run-upstream.mjs --dry-run
node benchmark/run-upstream.mjs                          # 完整官方 15 次 CPU 采样 + 简化报告与对比图
node benchmark/run-upstream.mjs --resume                 # 断点续跑缺失的框架/基准组合
node benchmark/run-upstream.mjs --frameworks vanillajs,solid,vue,react-hooks
node benchmark/run-upstream.mjs --count 5                # 快速验证
```

仅重新生成报告和图片（无需重跑浏览器测试）：

```bash
node benchmark/generate-report.mjs
node benchmark/generate-report.mjs --no-images
```

### 生成产物（`benchmark/results/`）

| 文件 | 说明 |
| --- | --- |
| `benchmark-summary.png` | 汇总对比图（加权几何平均排行 + 简化官方配色表） |
| `benchmark-table.png` | 完整官方配色表（含 95% CI、倍率、内存与体积） |
| `benchmark-chart.png` | 可视化图表（总分、内存、Brotli 体积、9 项 CPU 操作细分） |
| `report.html` | 交互式简化报告（预渲染 6 组视图，瞬时切换 Mean/Median 与 Total/Script/Render） |
| `REPORT.md` | Markdown 对比表 |
| `results.json` | 归一化结果数据 |

上游原生完整表格位于 `.cache/js-framework-benchmark/webdriver-ts-results/dist/index.html`，可在 `.cache/js-framework-benchmark` 中运行 `npm start` 后访问查看。
