# 包级完整性清单

- 规范版本：6.1.0
- 结构版本：2
- 生成范围：本规范目录内全部Markdown文件
- 哈希算法：SHA-256
- 路径格式：相对包根目录的POSIX路径，跨操作系统保持一致
- 说明：本清单自身不参与自哈希；ZIP哈希在最终交付时单独报告。
- 校验边界：表中哈希对应发布ZIP内的原始UTF-8字节；项目Git若自动转换LF/CRLF，应先按仓库换行策略规范化后再比较内容哈希。

| 相对路径 | SHA-256 |
|---|---|
| `.ai-engineering/RULES_INDEX.md` | `6ee772e39d3ef2e5dc8905d1a27694e4681130805ce39be433d32f9a0b1ef1f5` |
| `.ai-engineering/VERSION.md` | `977016476a593373647a7cd6e37f7a076cc79b429bdeadb3b694ed242ca17546` |
| `.ai-engineering/disciplines/hardware/PCB设计与审核规范.md` | `6bfa80a67adf1086e85ffa3be43484eca0afcc14b7a9699d86704e88c096eeaf` |
| `.ai-engineering/disciplines/hardware/原理图审核规范.md` | `0ce1234970dc04aeed525caeb9d4014c0fb8b2e7f7148b2331ef5780e61f81a8` |
| `.ai-engineering/disciplines/hardware/电子硬件工程总规范.md` | `0145aa5a2e7b0b538edb70bc7e8f07c57d971e7ed2f6068cf810fe1927fc3fbd` |
| `.ai-engineering/disciplines/integration/软硬件协同分析规范.md` | `3700039ef3d2d2669f574ead7919a84b5faf32fa89ccb41ba746a06943a39ebd` |
| `.ai-engineering/disciplines/lifecycle/供应链与现场维护规范.md` | `06245ba7295923385417da4977be002b499dee2e57c9d0f19bc48a9f8333d19d` |
| `.ai-engineering/disciplines/manufacturing/生产制造与校准规范.md` | `25ac8cbe7ea558ae0cbf72892bd62aec554beab1ddd14cf64085b9af5084c345` |
| `.ai-engineering/disciplines/mechanical/机械热与可靠性规范.md` | `772ad1f3e323c1e787a9e0814a0fb5f3509b0bca708d4b7bd9e25688d3989a98` |
| `.ai-engineering/disciplines/security/安全合规与发布规范.md` | `4e10bd6647aea6935fd252e47beaa58cf56d46ba53adae5a57c734f789d5196b` |
| `.ai-engineering/disciplines/software/嵌入式软件工程规范.md` | `df50a429cb3b4bb62aeb462b9ad6860110e022fc5cb5f271c366a91232d7f6be` |
| `.ai-engineering/disciplines/system/系统工程与需求规范.md` | `c9131fc8d17cfef6fcb1773b1317dd8544c38e3db2c8f15dfd829cc78fdc9070` |
| `.ai-engineering/disciplines/testing/真实测试与交付规范.md` | `fd8166775f511060fb7f03a7c03a32009477882bb975e40d08e55a694519d51a` |
| `.ai-engineering/installation/MANIFEST.md` | `faf5dc1d3f46d98e05a8d445e84c40a5f142d5ee8594f0846f3b6a4495a9e275` |
| `.ai-engineering/installation/UPGRADE_MIGRATION.md` | `e4eb37f9e083eecb4a17409f5d60488f3471144be5f65be484d914d3ef41f9da` |
| `.ai-engineering/installation/卸载与恢复.md` | `8e3847f29be6d002e5b962819dd4768bc1dde7d13de268bfaf775c602e8a3367` |
| `.ai-engineering/installation/多AI工具接入.md` | `64289cf39bc6b5f84323d4b7d814879b047ec658b1ea475b9a98227c3808b141` |
| `.ai-engineering/installation/已有项目增量接入.md` | `412abb76c92f82bcd898aa17843f13e090e7a7b6bec6778f0f51105c6f45fbe9` |
| `.ai-engineering/installation/新项目安装.md` | `4695909ea2c4a0d725c673d809c9f2459bf77b99d22dce677611ffb03d41359c` |
| `.ai-engineering/installation/版本升级与冲突处理.md` | `02275e9ce062f549164a7c5bbfd684a9e6d905040ddffc290169be86cb97986b` |
| `.ai-engineering/project-framework/现有项目目录映射规则.md` | `cbba9b26a85e2d74173dca83f39d4b8b496564b56be4695733aeb5dfc8b725d8` |
| `.ai-engineering/project-framework/目录框架适用与裁剪规则.md` | `6b7cd6385d88a52aef6a7ccc7a27c2e96ed8d58b2256a4bd17902146d054d346` |
| `.ai-engineering/project-framework/项目目录框架_V1.20.md` | `fd6e979fb8feeef21bd187b521f00fdf9940685a61b2a8cbdf66e8f4dbb8192f` |
| `.ai-engineering/project/ENABLED_DISCIPLINES.md` | `38619a3d26522542d030334aba32bf289439d02cd06d96481406310acef7762a` |
| `.ai-engineering/project/HARDWARE_PROFILE.md` | `7100bf42b13e4f0ddedfbfcbdae7dbe791849b11fd57e1caba6c7727e4f45594` |
| `.ai-engineering/project/MANUFACTURING_PROFILE.md` | `f379951896e2cce3793aa8fef0c6b5845c5ffcc55055b22d6dec1ab2e6c3da46` |
| `.ai-engineering/project/PROJECT_PROFILE.md` | `3273b6d7b2a16378ea0b219bb4583d2f85c8b51e6d14dcaafe34a33b03dab9a7` |
| `.ai-engineering/project/SECURITY_PROFILE.md` | `f815f7df8b9e8b60851c678e54cd4d8802eb4993854424c6e1d983b2c3460a9a` |
| `.ai-engineering/project/SOFTWARE_PROFILE.md` | `a968ee35ef3ae6e2721da346219796801b666f24801f0d3ef32a52e9855c5c84` |
| `.ai-engineering/project/SYSTEM_PROFILE.md` | `39d05f55f1cb30898d46487c64892f695b394e6c2a6c20b067d901a9141531a3` |
| `.ai-engineering/project/TEST_PROFILE.md` | `e582caed17f208608d8731f4e63430e447c82141d30b228f0140fa64a6248559` |
| `.ai-engineering/project/TOOL_CAPABILITIES.md` | `453ba70c66f67d14d0b7e4929873c8431c8670e367d291d4d79d4a923c2bf70c` |
| `.ai-engineering/rules/00_规范效力与加载规则.md` | `871fbac744546d8ca37ffb0ab31ce73769bcc2e01ba912bf86208962e6773c52` |
| `.ai-engineering/rules/01_通用工程开发约束.md` | `93244ffd1c7aeb51383c4e3a87520bcdcd1f6afc1fa988b6409aab07ad93ef37` |
| `.ai-engineering/rules/02_安全与权限约束.md` | `dfca1fa544fca8c9fba3785a29af95f44d4b70891104e398e2d0b9062715ae18` |
| `.ai-engineering/rules/03_证据与完成判定.md` | `d5b8550c9f20b43b84ed1310249ef0e2be1f5ee6613e2409cf51014f79d430e4` |
| `.ai-engineering/rules/04_Git与变更管理.md` | `6f25be978850108553b045c8409a4d6405e2a0ce1c289675811608680a636371` |
| `.ai-engineering/rules/05_数据版本与兼容性.md` | `65d914238c02a2d39ace5189900c75194c3207d00abdcd24bcc5943de7bbfbd2` |
| `.ai-engineering/templates/AI加载回执.md` | `88881e456763be6e0cf22b0863a383c5ad680f12de4775d95fba0e4ff74ae501` |
| `.ai-engineering/templates/DECISIONS.md` | `2dfd0405d48971b02c929ec013e8c2c85835fc3b7acb3cd88705eced7f1aa112` |
| `.ai-engineering/templates/HANDOFF.md` | `3b0b8d243b92d6deef685c0a4f7b40b0b9cd304dc079a16d96ab88d28d62d5fc` |
| `.ai-engineering/templates/INPUT_HASHES.md` | `aacc58efb7b4ee3893ca3caff0f218b9dbad75d788c0eee43e439b411e6eb0c2` |
| `.ai-engineering/templates/PCB审核报告.md` | `3fcdab325ac7349867d889ce3399b55264d878b21d0882ab1b5f2de9615f64cf` |
| `.ai-engineering/templates/STATUS.md` | `8e56305db14085aaa88d5b02590b2077e96f54cc4ea308fb8dfb12f45947a426` |
| `.ai-engineering/templates/TASK_PLAN.md` | `51be78aee17bd69ca04015e03b9e447370ea2002ebdf03117a00cc0133b1ee45` |
| `.ai-engineering/templates/交付检查表.md` | `0690b067a9c1358f371b14a10102456217dd5b851c257fd2ce780beb315dbee9` |
| `.ai-engineering/templates/原理图审核报告.md` | `8d5066a078458c5d998a8f2ef2505d32269dd6897d843ac1bdc91c17d1d14c07` |
| `.ai-engineering/templates/测试记录.md` | `0729f05eab5e58e110387f3331cc413e90712c42f2f9ac0408a5f732d1c850a6` |
| `.ai-engineering/templates/软件分析报告.md` | `3db85ea850221cb1a64dff517a0229d4d6219b10af14d5515c11a9758a8bf162` |
| `.ai-engineering/templates/软硬件协同问题单.md` | `62b0642b87024fbda3d211a84edeaf3640a37e15952ab532c253bdba8c854dae` |
| `.ai-engineering/templates/问题整改闭环.md` | `cda2295178762d6ebe12bce5f219256088d2f8863d725f769cce1aaecd8302b7` |
| `.ai-engineering/work/README.md` | `87bdac4b80a3d2f62677a82f8c7ac8327e5c264c70213e5b57a93c763de4e425` |
| `.ai-engineering/workflows/PCB设计工作流.md` | `169882db3a5c434e3f01b15a439b61b4958d6728b60c4e5ae08cd952da7786b3` |
| `.ai-engineering/workflows/原理图审核工作流.md` | `aaa2b641eb17b246d49e909a8493609057e79d77b202d4b740020b77ce2dfe44` |
| `.ai-engineering/workflows/发布交付工作流.md` | `bf9ca35ea3ed820500bc5d5de60b64d7318954f6d18234d42cba88fa81dc54bc` |
| `.ai-engineering/workflows/安全合规工作流.md` | `d1ea627693ec707bccfc2ddccbc4607b08d4d643990f8032fc3a75c1a1a75c1b` |
| `.ai-engineering/workflows/测试与问题整改工作流.md` | `4ba61ac4c6b86467ba8f9419b756f76acdb5c57003b6eea572974ba86cfe6dda` |
| `.ai-engineering/workflows/生产交付工作流.md` | `2b72e92c5f4ce48c195ec8c4cc6ea89c0aef0171dd16ec22390b81bdb0c1f4b3` |
| `.ai-engineering/workflows/系统工程工作流.md` | `1b976f619e5f23be0f35f39d3a2af4030fad6eb5ff97f9377e89c85d1d24f375` |
| `.ai-engineering/workflows/软件任务工作流.md` | `e9285f06db05fa7048a78316ed27c22931d6648073af1748bad559d5a1d9a3a7` |
| `.ai-engineering/workflows/软硬件协同分析工作流.md` | `156729e25e9c5484557cf80ee6120df270f331398e006a3c9a0201609edffcef` |
| `.github/copilot-instructions.md` | `3f9af0a81b66088f7959645dc4e6cf74de391168d4f60f7f889d0a713ae153d7` |
| `AGENTS.md` | `79947871421a15b160a060de0dc719852ce053f30ac04e504c5d0dc95baa145a` |
| `AI-INSTRUCTIONS.md` | `5b9fa521cc94be1874db2e20a41fde3760594ffb538e0f62519c962b17ed7bf5` |
| `CLAUDE.md` | `8b0a2714495013b9bb446f8d3b51ed43517080666eca2636fc19942b7e11e157` |
| `GEMINI.md` | `4a39af3bbe217d6d36946d16757c8427913a757098cb4ba08c8821ae26c84b28` |
| `README.md` | `4edaf90211b0bcc37932fce92b420ebcc2a5298031da7776711cdbfaa787a380` |
