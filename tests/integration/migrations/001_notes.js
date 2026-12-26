migrate(function (app) {
    app.schemas.create({
        name: "notes",
        type: "base",
        fields: [{ name: "title", type: "string", required: true }],
        rules: {
            list: { mode: "public", expr: "" },
            get: { mode: "public", expr: "" },
            add: { mode: "auth", expr: "" },
            update: { mode: "auth", expr: "" },
            delete: { mode: "auth", expr: "" }
        }
    });
}, function (app) {
    app.schemas.drop("notes");
});
