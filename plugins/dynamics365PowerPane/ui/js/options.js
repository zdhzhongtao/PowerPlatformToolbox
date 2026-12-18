/**
 * Dynamics 365 Power Pane - options page
 *
 * MV2 -> MV3 迁移点：
 *  1. browser.extension.getURL -> chrome.runtime.getURL
 *  2. XMLHttpRequest 读扩展资源 -> fetch
 *  3. chrome.storage.sync 在未登录同步账号 / 打包为未打包扩展时可能不可用，
 *     这里回落到 chrome.storage.local，避免设置页报错。
 */
(function () {
    "use strict";

    var api = (typeof browser !== "undefined" && browser.runtime) ? browser : chrome;

    function storageGet(callback) {
        if (api.storage && api.storage.sync) {
            try {
                api.storage.sync.get(null, function (items) {
                    if (api.runtime && api.runtime.lastError) {
                        api.storage.local.get(null, function (localItems) {
                            callback(localItems || {});
                        });
                        return;
                    }
                    if (items && Object.keys(items).length > 0) {
                        callback(items);
                        return;
                    }
                    // 若 sync 为空，尝试读取之前回落写入到 local 的配置
                    if (api.storage.local) {
                        api.storage.local.get(null, function (localItems) {
                            callback(localItems || items || {});
                        });
                    } else {
                        callback(items || {});
                    }
                });
                return;
            } catch (error) {
                /* 同步存储不可用，走本地存储 */
            }
        }
        api.storage.local.get(null, function (localItems) {
            callback(localItems || {});
        });
    }

    function storageSet(dataToSave, callback) {
        if (api.storage && api.storage.sync) {
            try {
                api.storage.sync.set(dataToSave, function () {
                    if (api.runtime && api.runtime.lastError) {
                        api.storage.local.set(dataToSave, function () {
                            callback(!(api.runtime && api.runtime.lastError));
                        });
                        return;
                    }
                    callback(true);
                });
                return;
            } catch (error) {
                /* 同步存储不可用，走本地存储 */
            }
        }
        api.storage.local.set(dataToSave, function () {
            callback(!(api.runtime && api.runtime.lastError));
        });
    }

    // Saves options to chrome.storage
    function saveOptions() {
        var dataToSave = {};
        var options = document.forms[0].elements;

        for (var i = 0; i < options.length; i++) {
            if (options[i].id) {
                dataToSave[options[i].id] = options[i].checked;
            }
        }

        storageSet(dataToSave, function (ok) {
            var status = document.getElementById("status");
            status.textContent = ok ? "Options saved." : "Failed to save options.";
            setTimeout(function () {
                status.textContent = "";
            }, 1000);
        });
    }

    // Loads options from chrome.storage
    function loadOptions() {
        storageGet(function (options) {
            for (var option in options) {
                if (!Object.prototype.hasOwnProperty.call(options, option)) {
                    continue;
                }
                var optionCheckbox = document.getElementById(option);
                if (optionCheckbox) {
                    optionCheckbox.checked = Boolean(options[option]);
                }
            }
        });
    }

    // Generates options page based on pane.html content
    function generateOptionsPage() {
        fetch(api.runtime.getURL("ui/pane.html"))
            .then(function (response) {
                if (!response.ok) {
                    throw new Error("ui/pane.html 加载失败，HTTP " + response.status);
                }
                return response.text();
            })
            .then(function (html) {
                var parser = new DOMParser();
                var paneDocument = parser.parseFromString(html, "text/html");
                var paneSections = paneDocument.getElementsByClassName("crm-power-pane-section");
                var options = document.getElementById("options");

                for (var i = 0; i < paneSections.length; i++) {
                    var optionsGroup = document.createElement("div");
                    var headerEl = paneSections[i].getElementsByClassName("crm-power-pane-header")[0];
                    var headerText = headerEl ? headerEl.textContent.trim() : "";
                    if (headerText) {
                        var groupHeader = document.createElement("h3");
                        groupHeader.textContent = headerText;
                        optionsGroup.appendChild(groupHeader);
                    }

                    var paneItems = paneSections[i].getElementsByClassName("crm-power-pane-subgroup");
                    for (var j = 0; j < paneItems.length; j++) {
                        var checkbox = document.createElement("input");
                        checkbox.type = "checkbox";
                        checkbox.checked = true;
                        checkbox.id = paneItems[j].id;

                        var labelText = paneItems[j].children[0]
                            ? paneItems[j].children[0].textContent.trim()
                            : paneItems[j].textContent.trim();

                        var optionsItem = document.createElement("label");
                        optionsItem.htmlFor = paneItems[j].id;
                        optionsItem.appendChild(checkbox);
                        optionsItem.appendChild(document.createTextNode(labelText));

                        optionsGroup.appendChild(optionsItem);
                    }

                    options.appendChild(optionsGroup);
                }

                // 面板项生成之后再读取已保存的勾选状态，避免被默认值覆盖
                loadOptions();
            })
            .catch(function (error) {
                console.error("[Power Pane] 生成设置页失败:", error);
            });
    }

    function bindButtons() {
        document.getElementById("save").addEventListener("click", saveOptions);

        document.getElementById("select-all").addEventListener("click", function () {
            var checkboxes = document.forms[0].elements;
            for (var i = 0; i < checkboxes.length; i++) {
                checkboxes[i].checked = true;
            }
        });

        document.getElementById("deselect-all").addEventListener("click", function () {
            var checkboxes = document.forms[0].elements;
            for (var i = 0; i < checkboxes.length; i++) {
                checkboxes[i].checked = false;
            }
        });
    }

    document.addEventListener("DOMContentLoaded", function () {
        bindButtons();
        generateOptionsPage();
    });
})();
