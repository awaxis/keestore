import type { IconDefinition } from '@fortawesome/free-solid-svg-icons'
import * as fas from '@fortawesome/free-solid-svg-icons'
import * as fab from '@fortawesome/free-brands-svg-icons'

/**
 * The 69 standard KeePass icons, by index, drawn with Font Awesome Free (CC BY 4.0).
 * A .kdbx file stores only the index, so every KeePass app shows its own artwork for it.
 * The comments give KeePass's name for each index.
 */
export const kpIcons: IconDefinition[] = [
  fas.faKey, //                  0  Key
  fas.faGlobe, //                1  World
  fas.faTriangleExclamation, //  2  Warning
  fas.faServer, //               3  NetworkServer
  fas.faThumbtack, //            4  MarkedDirectory
  fas.faComments, //             5  UserCommunication
  fas.faPuzzlePiece, //          6  Parts
  fas.faFileLines, //            7  Notepad
  fas.faPlug, //                 8  WorldSocket
  fas.faIdCard, //               9  Identity
  fas.faFileCircleCheck, //      10 PaperReady
  fas.faCamera, //               11 Digicam
  fas.faWifi, //                 12 IRCommunication
  fas.faVault, //                13 MultiKeys
  fas.faAtom, //                 14 Energy
  fas.faBarcode, //              15 Scanner
  fas.faCertificate, //          16 WorldStar
  fas.faCompactDisc, //          17 CDRom
  fas.faDesktop, //              18 Monitor
  fas.faEnvelope, //             19 EMail
  fas.faGear, //                 20 Configuration
  fas.faClipboardCheck, //       21 ClipboardReady
  fas.faFileCirclePlus, //       22 PaperNew
  fas.faTv, //                   23 Screen
  fas.faLeaf, //                 24 EnergyCareful
  fas.faInbox, //                25 EMailBox
  fas.faFloppyDisk, //           26 Disk
  fas.faHardDrive, //            27 Drive
  fas.faFileCircleQuestion, //   28 PaperQ
  fas.faUserLock, //             29 TerminalEncrypted
  fas.faTerminal, //             30 Console
  fas.faPrint, //                31 Printer
  fas.faTableCellsLarge, //      32 ProgramIcons
  fas.faRocket, //               33 Run
  fas.faSliders, //              34 Settings
  fas.faLaptop, //               35 WorldComputer
  fas.faBoxArchive, //           36 Archive
  fas.faBuildingColumns, //      37 Homebanking
  fab.faWindows, //              38 DriveWindows
  fas.faClock, //                39 Clock
  fas.faMagnifyingGlass, //      40 EMailSearch
  fas.faFlag, //                 41 PaperFlag
  fas.faMemory, //               42 Memory
  fas.faTrashCan, //             43 TrashBin
  fas.faNoteSticky, //           44 Note
  fas.faCircleXmark, //          45 Expired
  fas.faCircleInfo, //           46 Info
  fas.faBox, //                  47 Package
  fas.faFolder, //               48 Folder
  fas.faFolderOpen, //           49 FolderOpen
  fas.faFileZipper, //           50 FolderPackage
  fas.faLockOpen, //             51 LockOpen
  fas.faLock, //                 52 PaperLocked
  fas.faCircleCheck, //          53 Checked
  fas.faPen, //                  54 Pen
  fas.faImage, //                55 Thumbnail
  fas.faBook, //                 56 Book
  fas.faList, //                 57 List
  fas.faUserSecret, //           58 UserKey
  fas.faWrench, //               59 Tool
  fas.faHouse, //                60 Home
  fas.faStar, //                 61 Star
  fab.faLinux, //                62 Tux
  fab.faAndroid, //              63 Feather
  fab.faApple, //                64 Apple
  fab.faWikipediaW, //           65 Wiki
  fas.faMoneyBill, //            66 Money
  fas.faSignature, //            67 Certificate
  fas.faMobileScreenButton //    68 BlackBerry
]

export const KP_ICON_COUNT = kpIcons.length

/** The Font Awesome names of the standard icons, by index: each picture is used once (CR-049). */
export const kpIconNames = (): string[] => kpIcons.map((i) => `${i.prefix}-${i.iconName}`)
