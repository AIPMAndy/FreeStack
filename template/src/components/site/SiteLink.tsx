import type { ReactNode } from 'react'

type LinkContent = {
  children: ReactNode
  className: string
  'aria-current'?: 'page'
  onClick?: () => void
}

export type RenderSiteLink = (props: LinkContent) => ReactNode

// Optional modules own their routes and search types. Core links remain ordinary anchors.
export function SiteLink({ renderLink, href, ...props }: LinkContent & { href: string; renderLink?: RenderSiteLink }) {
  return renderLink ? renderLink(props) : <a href={href} {...props} />
}
