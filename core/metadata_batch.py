# -*- coding: utf-8 -*-
"""
收尾写元数据前，把同一个文件的多条写入合并成一条。

一张认出鸟种的照片会排两条：「标题 / 关键字 / 罕见度」一条，「星级 / 题注 / 分数」一条，
待确定鸟种还会再加一条标题。逐条写就要把同一个文件打开、改写好几遍。

Merge several queued writes for the same file into one before the final
metadata pass. An identified photo queues a species item and a rating item;
writing them separately rewrites the same file more than once.
"""
from __future__ import annotations

from typing import Any, Dict, Iterable, List


def merge_items_by_file(items: Iterable[Dict[str, Any]]) -> List[Dict[str, Any]]:
    """
    按文件合并写入条目，结果与按原顺序逐条写入相同：后面的值覆盖前面的，关键字合在一起。

    值为 None 的字段视为「这条没提到」，不会盖掉前面条目的值；写入时空的 IUCN 等级同样
    会被跳过，按没提到处理。输入的字典不会被改动。

    参数:
    items (Iterable[Dict[str, Any]]): 写入条目，每条带 'file'

    返回:
    List[Dict[str, Any]]: 每个文件一条，按文件首次出现的顺序

    Merge write items per file with the same outcome as writing them in order:
    later values win and keywords are unioned. None counts as "not mentioned",
    and so does an empty IUCN category, which the writers skip. The input dicts
    are left untouched. Returns one item per file, in first-seen order.
    """
    merged: Dict[str, Dict[str, Any]] = {}
    for item in items:
        target = merged.setdefault(item['file'], {'file': item['file']})
        for key, value in item.items():
            if key == 'file' or value is None:
                continue
            if value == '' and key == 'iucn_category':
                continue
            if key == 'keywords':
                target[key] = list(dict.fromkeys([*target.get(key, []), *value]))
            else:
                target[key] = value
    return list(merged.values())
