pub const HELP: &str = "fb: Facebook + Messenger CLI for LLMs. Drives its own headless Chrome; run `fb login` once.
Output: TSV, one record per line. Short refs (p3k9a post, c8x2f chat, u1abc profile) are accepted wherever that thing is expected.
<who>: me | name | @vanity | id | url | ref    <chat>: name | ref | id | @person    <post>: ref | /path | url

READ
  resolve <ref>                     original URL, path or thread id for a saved ref; no navigation
  feed/posts --reaction-state prepends ru<TAB>label<TAB>aria-pressed metadata to each post.
  feed [-n 10] [--refresh] [--full] [--urls]   next posts (scrolls on): ref, author, time, react/comment/share, text
  posts [who] [-n 10] [--continue]    same, for a profile / page / group; --continue reuses the scan, -n is cumulative
  post-menu <post> [--press <label>]...   a post's actions menu, pressing each label in turn (submenus, dialogs such as Report): from, title, text, option<TAB>label<TAB>detail<TAB>on, done, note lines
  saved [-n 10] [--full] [--urls]     your saved posts, same rows as feed
  view <post> [-n 10]                by, stats, text, then c<TAB>author<TAB>time<TAB>text per comment
  profile [who]                      key<TAB>value lines
  friends [who] [-n 30]              name, ref, mutual friends
  groups [-n 100] [--urls]           groups you have joined: name, ref, privacy and size
  events [-n 50] [--urls]            events from your events page: name, ref, date and place info
  pages [-n 100] [--urls]            pages from your pages page: name, ref, category and follower info
  places [-n 50] [--urls]            places from the places page: name, ref, category and location info
  members <group> [-n 200] [--urls]  people in a group: name, ref, role or join info
  search <q> [--type top|posts|people|friends|photos|videos|pages|places|groups|events|marketplace] [-n 10]   top = All (default); friends = people narrowed by the Friends chip; marketplace rows are title, ref, price and place
  marketplace [query] [-n 20]        browse Marketplace listings (the recommended feed, or search with a query): title, ref, price and place
  notifs [-n 15]                     time, !=unread, text, ref
MESSENGER
  chats [-n 20] [--unread] [--archived] [--active] [name]    ref, flags(! unread, g group, e e2ee), time, name, preview, status (Facebook's activity text, e.g. \"Active now\"; empty when it shows none); --archived lists the archived view instead of the inbox; --active lists only chats with a status
  read <chat> [-n 20] [--all]        `# date` lines, then `HH:MM sender: text` ([img] [file], {emoji} reactions); --all reads to the start of the conversation and ends with `# all` (or `# more` when it had to stop early)
  send <chat> <text> [--file path]... [--dry]   file or image, 25MB max each, one message per file then the text. Options BEFORE `--`; after `--` is text. Name must match exactly (or use ref / --fuzzy)
  unsend <chat> [--match text] [--dry]   remove your newest loaded message (containing text) for everyone
  archive <chat> [--dry]             move a chat from the inbox to the archived view
  chatmembers <chat> [-n 200]        members of a group chat: name, ref, role (admin)
  deletechat <chat> [--dry]          delete a chat permanently from the inbox list
  msgreact <chat> <like|love|care|haha|wow|sad|angry> [--match text] [--nth n]   react to the newest message (or the nth newest containing text)
  reply <chat> <text> --match text [--nth n] [--file path]...   reply to the (nth newest) message containing text (quotes it), then send like `send`
  unlock [-]                         once: restore end-to-end encrypted chats; PIN read from $FB_PIN or stdin
ACT
  post <text> [--img file]... [--video file]... [--to public|friends|me | --group URL [--anonymous]]   confirmed: posted<TAB>ref<TAB>path (pending<TAB>ref<TAB>path or pending: accepted, still publishing; do not retry)
  comment <post> <text>
  react <post> [like|love|care|haha|wow|sad|angry|none]
  delete <post>                      your own posts only
  friend-add <who>                   send a friend request (reports existing friends / pending requests)
  group-join <group>                 join a group (reports joined / requested; membership questions come back as questions<TAB>n then q<TAB>text lines)
  group-apply <group> <answer>...    join a group by answering its membership questions in order (a choice question takes the option text)
  group-leave <group>                leave a group (reports not-a-member; a pending request is left alone)
  group-create <name> --privacy public|private [--hidden] [--dry]   create a group; confirms with the new group's URL, never sends invitations
  group-invite <group> <friend>... [--dry]   invite friends by exact name; reports invited<TAB>count
  group-photos <group> [-n 50]        a group's photos: name, photo URL, description
  group-videos <group> [-n 100]      a group's videos: title, video URL, uploader
  pokes [-n 100]                     who poked you and suggested pokes: name, profile URL, detail, action
  poke <who> [--dry]                 poke a person from the pokes page (poke back, or a suggested poke)
  group-files <group> [-n 100]       a group's files: name, sharing-post URL, type/date/uploader
  group-events <group> [-n 100]      a group's events: title, event URL, date/creator
  group-about <group>                a group's About tab: section, blank, section text
  profile-photos <who> [-n 100] [--by]   a profile's photos (of them; --by = their own uploads): name, photo URL
  profile-albums <who> [-n 100]      a profile's photo albums: name, album URL, photo count
  profile-reels <who> [-n 100]       a profile's reels: name, reel URL, view count
  sell <title> --price N [--condition new|like-new|good|fair] [--category name] [--desc text] [--img file]... [--video file]   create a Marketplace listing; price 0 = free; at least one photo or video, 10 max
  listing-message <listing> <text>   message a Marketplace seller from the listing page
  follow <ref|url|@handle|id>        follow their public posts without a friend request; --undo unfollows, --dry only reports
BROWSER (fallback; named tabs are separate from normal commands)
  page <name> open <url> | snapshot [filter]   bounded text + refs; max 6 pages
  page <name> click <ref> | fill <ref> <text> | key <Ctrl+a|Enter|...> | scroll <dx> <dy>
  page <name> upload <ref> <files>... | eval <js> | cdp <method> <json> | shot <file> | close
  Form/editor values are omitted; use eval for explicit value reads.
  Refs expire on snapshot/navigation/action. ok means input dispatched, not saved; read back to confirm.
OTHER
  batch \"cmd\" \"cmd\" ...             run commands in parallel (or one per stdin line); output grouped under `## i cmd`
  login [--visible] [--from port|ws-url]   first run: copies your Chrome's Facebook session (one Allow click)
        --close-source closes the explicit source browser after reading its session
  --version | status | stop (daemon; hidden browser keeps running) | quit (daemon + hidden browser) | eval [url] <js> | shot <file> [url] | ax [url]
Env (read by the daemon when it starts: `fb quit` to apply a change): FB_TIMEOUT=sec per command (150), FB_PROFILE=dir (non-WSL), FB_CDP=port|ws-url (use your own Chrome).
Each command runs in its own tab: invoke several at once (shell & or batch) for concurrency.";
