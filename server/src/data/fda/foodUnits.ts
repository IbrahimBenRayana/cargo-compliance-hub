/**
 * Units FDA takes for the packaging of food (PG26). Containers: SG Tables
 * 9-26 and 10-25. Base units, the amount in the smallest package: SG Tables
 * 9-27 and 10-26. Descriptions are FDA's, written out where it shortens them.
 */
import type { CodeEntry } from './types.js';

const list = (text: string): CodeEntry[] =>
  text.trim().split('\n').map((line) => { const [code, ...rest] = line.trim().split(' '); return { code, description: rest.join(' ') }; });

export const FDA_FOOD_CONTAINER_UNITS: readonly CodeEntry[] = list(`
  CS Case
  CT Carton
  BX Box
  BO Bottle, cylindrical
  BG Bag
  CX Can, cylindrical
  CA Can, rectangular
  JR Jar
  PO Pouch
  PA Packet
  PK Package or pack
  DR Drum
  PAL Pallet
  AE Aerosol
  AM Ampoule, not protected
  AP Ampoule, protected
  AT Atomizer
  BA Barrel (container)
  BB Bobbin
  BC Bottle crate or rack
  BE Bundle
  BF Balloon, not protected
  BH Bunch
  BI Bin
  BJ Bucket
  BK Basket
  BL Bale, compressed
  BN Bale, not compressed
  BP Balloon, protected
  BQ Bottle, protected, cylindrical
  BR Bar
  BS Bottle, bulbous
  BU Butt
  BV Bottle, protected, bulbous
  BZ Bars in a bundle, bunch or truss
  CAG Cage
  CB Crate, beer
  CC Churn
  CE Creel
  CF Coffer
  CH Chest
  CI Canister
  CJ Coffin
  CK Cask
  CL Coil
  CO Carboy, not protected
  CON Container
  CP Carboy, protected
  CR Crate
  CU Cup
  CV Cover
  CY Cylinder
  CZ Canvas
  DJ Demijohn, not protected
  DP Demijohn, protected
  EN Envelope
  FC Crate, fruit
  FD Crate, framed
  FI Firkin
  FL Flask
  FO Footlocker
  FR Frame
  GB Bottle, gas
  HG Hogshead
  HR Hamper
  JC Jerrican, rectangular
  JG Jug
  JT Jute bag
  JY Jerrican, cylindrical
  KEG Keg
  KIT Kit
  MB Bag, multi-ply
  MC Crate, milk
  MS Sack, multiwall
  MT Mat
  NE Unpacked or unpackaged
  NS Nest
  NT Net
  PC Parcel
  PH Pitcher
  PL Pail
  PT Pot
  PU Tray or tray pack
  PY Plates in a bundle, bunch or truss
  RG Ring
  RO Roll
  SA Sack
  SC Crate, shallow
  SD Spindle
  SE Sea chest
  SH Sachet
  SK Case, skeleton
  SL Slipsheet
  SU Suitcase
  SW Shrinkwrapped
  SZ Sheets in a bundle, bunch or truss
  TB Tub
  TC Tea chest
  TD Tube, collapsible
  TK Tank, rectangular
  TN Tin
  TO Ton
  TR Trunk
  TS Truss
  TU Tube
  TY Tank, cylindrical
  TZ Tubes in a bundle, bunch or truss
  VA Vat
  VG Bulk gas at 1031 mbar
  VI Vial
  VL Bulk liquid
  VO Bulk, solid, large particles
  VP Vacuum-packed
  VQ Bulk liquefied gas
  VR Bulk, solid, granular particles
  VY Bulk, solid, fine particles
  WB Wickerbottle
`);

export const FDA_FOOD_BASE_UNITS: readonly CodeEntry[] = list(`
  KG Kilograms
  G Grams
  LB Pounds
  OZ Ounces, weight
  L Liters
  ML Milliliters
  FOZ Fluid ounces
  GAL Gallons (US)
  PCS Pieces
  NO Number
  DOZ Dozen
  T Metric tons
  BBL Barrels (42 gallons each)
  BOL Boluses
  CAP Capsules
  CAR Carats
  CFT Cubic feet
  CG Centigrams
  CM3 Cubic centimeters
  CYD Cubic yards
  DPC Dozen pieces
  DPR Dozen pairs
  GR Gross
  KM3 1,000 cubic meters
  M3 Cubic meters
  MCG Micrograms
  MG Milligrams
  PRS Pairs
  PTL Pints, liquid (US)
  QTL Quarts, liquid (US)
  STN Short tons (2,000 lb)
  TAB Tablets
  TON Long tons (2,240 lb)
  TOZ Ounces, troy or apothecary
`);
