/**
 * Form Workbench for Dataverse - options page
 *
 * Builds the settings list from ui/pane.html so the options page always stays
 * in sync with the actions defined in the dock. Preferences are stored under
 * each action's element id; both chrome.storage.sync and chrome.storage.local
 * are supported (sync falls back to local when unavailable).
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
                    // If sync is empty, check settings previously saved to local as a fallback.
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
                /* sync unavailable: fall back to local */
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
                /* sync unavailable: fall back to local */
            }
        }
        api.storage.local.set(dataToSave, function () {
            callback(!(api.runtime && api.runtime.lastError));
        });
    }

    function showStatus(message, isError) {
        var status = document.getElementById("status");
        if (!status) {
            return;
        }
        status.textContent = message;
        status.className = "fw-opt-status" + (isError ? " fw-opt-status-error" : " fw-opt-status-ok");
        window.clearTimeout(showStatus._timer);
        showStatus._timer = setTimeout(function () {
            status.textContent = "";
            status.className = "fw-opt-status";
        }, 2200);
    }

    function getCheckboxes() {
        var form = document.getElementById("options");
        return form ? form.querySelectorAll('input[type="checkbox"]') : [];
    }

    // Saves options to chrome.storage
    function saveOptions() {
        var dataToSave = {};
        var checkboxes = getCheckboxes();

        for (var i = 0; i < checkboxes.length; i++) {
            if (checkboxes[i].id) {
                dataToSave[checkboxes[i].id] = checkboxes[i].checked;
            }
        }

        storageSet(dataToSave, function (ok) {
            if (ok) {
                showStatus("Changes saved", false);
            } else {
                showStatus("Could not save changes", true);
            }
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
                if (optionCheckbox && optionCheckbox.type === "checkbox") {
                    optionCheckbox.checked = Boolean(options[option]);
                }
            }
        });
    }

    function filterOptions(rawQuery) {
        var query = String(rawQuery || "").trim().toLowerCase();
        var groups = document.querySelectorAll(".fw-opt-group");
        var visibleRows = 0;

        for (var i = 0; i < groups.length; i++) {
            var group = groups[i];
            var rows = group.querySelectorAll(".fw-opt-row");
            var groupVisible = 0;
            for (var j = 0; j < rows.length; j++) {
                var haystack = rows[j].textContent.toLowerCase();
                var hit = !query || haystack.indexOf(query) > -1;
                rows[j].hidden = !hit;
                if (hit) {
                    groupVisible++;
                }
            }
            group.hidden = groupVisible === 0;
            visibleRows += groupVisible;
        }

        var empty = document.getElementById("fw-opt-empty");
        if (empty) {
            empty.hidden = visibleRows !== 0;
        }
    }

    // Generates the options page from ui/pane.html content
    function generateOptionsPage() {
        fetch(api.runtime.getURL("ui/pane.html"))
            .then(function (response) {
                if (!response.ok) {
                    throw new Error("ui/pane.html load failed, HTTP " + response.status);
                }
                return response.text();
            })
            .then(function (html) {
                var parser = new DOMParser();
                var paneDocument = parser.parseFromString(html, "text/html");
                var paneSections = paneDocument.getElementsByClassName("fw-section");
                var options = document.getElementById("options");

                for (var i = 0; i < paneSections.length; i++) {
                    var section = paneSections[i];
                    var titleEl = section.getElementsByClassName("fw-section-title")[0];
                    var titleText = titleEl ? titleEl.textContent.trim() : "";
                    var paneItems = section.getElementsByClassName("fw-item");

                    if (!paneItems.length) {
                        continue;
                    }

                    var group = document.createElement("section");
                    group.className = "fw-opt-group";

                    if (titleText) {
                        var groupTitle = document.createElement("h2");
                        groupTitle.className = "fw-opt-group-title";
                        groupTitle.textContent = titleText;
                        group.appendChild(groupTitle);
                    }

                    var card = document.createElement("div");
                    card.className = "fw-opt-card";

                    for (var j = 0; j < paneItems.length; j++) {
                        var item = paneItems[j];
                        if (!item.id) {
                            continue;
                        }

                        var textEl = item.getElementsByClassName("fw-txt")[0];
                        var labelText = textEl ? textEl.textContent.trim() : item.textContent.trim();
                        var shortKey = item.id.replace(/^fw-action-/, "");

                        var row = document.createElement("label");
                        row.className = "fw-opt-row";
                        row.htmlFor = item.id;

                        var checkbox = document.createElement("input");
                        checkbox.type = "checkbox";
                        checkbox.id = item.id;
                        checkbox.checked = true;

                        var switchEl = document.createElement("span");
                        switchEl.className = "fw-opt-switch";
                        switchEl.setAttribute("aria-hidden", "true");

                        var nameEl = document.createElement("span");
                        nameEl.className = "fw-opt-name";
                        nameEl.textContent = labelText;

                        var keyEl = document.createElement("code");
                        keyEl.className = "fw-opt-key";
                        keyEl.textContent = shortKey;

                        row.appendChild(checkbox);
                        row.appendChild(switchEl);
                        row.appendChild(nameEl);
                        row.appendChild(keyEl);
                        card.appendChild(row);
                    }

                    group.appendChild(card);
                    options.appendChild(group);
                }

                // Load saved state only after the rows exist, so defaults do not overwrite it.
                loadOptions();
                filterOptions(document.getElementById("fw-opt-filter").value);
            })
            .catch(function (error) {
                console.error("[Form Workbench] Failed to build the options page:", error);
                showStatus("Failed to load actions", true);
            });
    }

    function bindButtons() {
        document.getElementById("save").addEventListener("click", saveOptions);

        document.getElementById("select-all").addEventListener("click", function () {
            var checkboxes = getCheckboxes();
            for (var i = 0; i < checkboxes.length; i++) {
                checkboxes[i].checked = true;
            }
        });

        document.getElementById("deselect-all").addEventListener("click", function () {
            var checkboxes = getCheckboxes();
            for (var i = 0; i < checkboxes.length; i++) {
                checkboxes[i].checked = false;
            }
        });

        var filter = document.getElementById("fw-opt-filter");
        if (filter) {
            filter.addEventListener("input", function () {
                filterOptions(filter.value);
            });
        }
    }

    document.addEventListener("DOMContentLoaded", function () {
        bindButtons();
        generateOptionsPage();
    });
})();
