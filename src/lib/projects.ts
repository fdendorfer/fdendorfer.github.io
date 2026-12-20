export interface ProjectFrontmatter {
	title: string;
	tagline: string;
	description: string;
	tech: string;
	repo: string;
	order: number;
	color: string;
}

const modules = import.meta.glob<{ frontmatter: ProjectFrontmatter; url: string }>(
	'../pages/projects/*.md',
	{ eager: true },
);

export const projects = Object.values(modules).sort(
	(a, b) => a.frontmatter.order - b.frontmatter.order,
);
