-- 范围版本的名称。范围版本在各本册上是一串不透明的引用（对照、区间、候选版本组、暂停都按它逐字相等来认），人在页上看到的
-- 也就只有这一串，认不出哪一串是哪个范围。这里给它配一个叫法和一句说明：只供人读，任何判断都不读这张表。
--
-- 名称不是决定：起错了可以改，改了也不动任何一本册，所以一个范围一行、后写的盖前写的，不留历次版本；谁在何时写的最后
-- 一次记在行上。没起名的范围不在表里，页上照旧显示那一串引用。
CREATE TABLE pilot_governance.scope_version_name (
    scope    text        NOT NULL,
    name     text        NOT NULL,
    note     text        NOT NULL DEFAULT '',
    named_by text        NOT NULL,
    named_at timestamptz NOT NULL,
    CONSTRAINT scope_version_name_pkey PRIMARY KEY (scope),
    CONSTRAINT scope_version_name_not_blank
        CHECK (btrim(scope) <> '' AND btrim(name) <> '' AND btrim(named_by) <> ''),
    CONSTRAINT scope_version_name_length
        CHECK (char_length(name) <= 40 AND char_length(note) <= 200)
);
