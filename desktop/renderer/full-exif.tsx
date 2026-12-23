import type { ExifCategory } from './exif-categories';
import { categoryIcon, exifIcon } from './exif-icons';
import { Icon } from './ui';
import { useTranslation } from './i18n';

/** The curated, labelled EXIF categories (`categorize` in exif-categories.ts decides what shows; this renders
 * it once for the Duplicates page and the Library browser preview, whose containers differ but whose rows —
 * icon, label, value — are the same). */
export function ExifCategorySections({ categories, sectionClassName, listClassName }: { categories: ExifCategory[]; sectionClassName?: string; listClassName?: string }) {
  const { t } = useTranslation();
  return <>{categories.map(category => <section key={category.id} {...(sectionClassName ? { className: sectionClassName } : {})} data-category={category.id}>
    <h4><Icon icon={categoryIcon(category.id)} size={14} />{t(category.title)}</h4>
    <dl {...(listClassName ? { className: listClassName } : {})}>{category.rows.map(row => <div key={row.tag}><dt><Icon icon={exifIcon(row.tag, row.label)} size={15} className="exif-field-icon" />{t(row.label)}</dt><dd>{t(row.value)}</dd></div>)}</dl>
  </section>)}</>;
}
