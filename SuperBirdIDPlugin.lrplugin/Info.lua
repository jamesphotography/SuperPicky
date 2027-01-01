return {
    LrSdkVersion = 11.0,
    LrSdkMinimumVersion = 8.0,

    LrToolkitIdentifier = 'com.superpicky.birdid.lightroom',
    LrPluginName = LOC "$$$/SuperBirdID/Info/PluginName=SuperPicky BirdID Plugin",

    LrInitPlugin = 'PluginInit.lua',

    -- 导出服务（通过导出菜单调用）
    LrExportServiceProvider = {
        {
            title = LOC "$$$/SuperBirdID/Info/ExportTitle=SuperPicky - Bird ID Export",
            file = 'SuperBirdIDExportServiceProvider.lua',
        },
    },

    -- 图库 → 增效工具额外信息 / Library → Plug-in Extras
    LrLibraryMenuItems = {
        {
            title = LOC "$$$/SuperBirdID/Info/MenuTitle=SuperPicky - Identify Current Photo",
            file = 'LibraryMenuItem.lua',
        },
    },

    -- 文件 → 增效工具额外信息：在任何模块里都能用 / File → Plug-in Extras, in every module
    LrExportMenuItems = {
        {
            title = LOC "$$$/SuperBirdID/Info/MenuTitle=SuperPicky - Identify Current Photo",
            file = 'LibraryMenuItem.lua',
        },
    },

    VERSION = { major=5, minor=0, revision=0, build=1, },
}
