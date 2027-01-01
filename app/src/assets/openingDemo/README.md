# 开场动画的演示照片 / Demo photos for the opening animation

图鉴里还没有照片时，「群鸟归树」用这里的照片演示。摄影：詹姆斯于震。已缩小，不含拍摄信息和定位。
Shown by the atlas opening while the user's atlas is empty. Photos by James Yu. Downsized, without EXIF or location.

- `<鸟种编号 class_id>-<序号>.webp`：最长边 400 像素；`-1` 留在枝头最上面 / longest side 400 px; `-1` stays on top of its branch.
- `lead-<class_id>.webp`：满屏开场的大图，同一种鸟也要有 `-1` / the full-screen lead; the same species needs a `-1` as well.

鸟名和分类由外壳按编号从 `species_ref.sqlite` 查，所以加减照片不用改代码。
Names and families are looked up by number in `species_ref.sqlite`, so adding or removing a photo needs no code change.
