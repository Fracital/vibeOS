// GTK gtkcalendar.c. Date selection, marks and month navigation.
// Locale presentation uses a supplied guest locale; LC_TIME translation and
// GTK calendar CSS gadget painting require further upstream ports.
import {GtkWidget,type WidgetProperties} from './widget';
export interface CalendarDay {year:number;month:number;day:number;current:boolean}
function utcDate(year:number,month:number,day:number):Date{const d=new Date(0);d.setUTCFullYear(year,month,day);d.setUTCHours(12,0,0,0);return d;}
export function calendarGrid(year:number,month:number,weekStart=0):CalendarDay[]{
	const first=utcDate(year,month,1),offset=(first.getUTCDay()-weekStart+7)%7;
	return Array.from({length:42},(_,i)=>{const d=utcDate(year,month,i-offset+1);return {year:d.getUTCFullYear(),month:d.getUTCMonth(),day:d.getUTCDate(),current:d.getUTCMonth()===month};});
}
function isoWeek(day:CalendarDay):number{
	const date=utcDate(day.year,day.month,day.day);
	date.setUTCDate(date.getUTCDate()+4-(date.getUTCDay()||7));
	const start=utcDate(date.getUTCFullYear(),0,1);
	return Math.ceil(((date.getTime()-start.getTime())/86400000+1)/7);
}
export class GtkCalendar extends GtkWidget{
	private readonly marked=new Set<number>();
	constructor(properties:WidgetProperties={}){
		const now=new Date();
		super({year:now.getFullYear(),month:now.getMonth(),day:now.getDate(),'show-heading':true,'show-day-names':true,'no-month-change':false,'show-week-numbers':false,locale:'en-US','week-start':0,...properties},'calendar');
		this.element.tabIndex=0;
		this.element.style.fontFamily='var(--vgtk-font-family, var(--vo-ui-font, "Noto Sans", sans-serif))';
		this.element.style.fontSize='12px';
		this.render();
	}
	private button(label:string,css:string,click:()=>void):HTMLButtonElement{
		const b=document.createElement('button');b.type='button';b.className=css;b.textContent=label;b.style.fontFamily='inherit';b.style.fontSize='inherit';b.onclick=click;return b;
	}
	getDate():{year:number;month:number;day:number}{return {year:this.getProperty('year'),month:this.getProperty('month'),day:this.getProperty('day')};}
	selectMonth(month:number,year:number):void{
		if(!Number.isInteger(month)||month<0||month>11||!Number.isInteger(year)||year<1)return;
		this.freezeNotify();this.setProperty('month',month);this.setProperty('year',year);this.thawNotify();this.emit('month-changed');
	}
	selectDay(day:number):void{if(Number.isInteger(day)&&day>=0&&day<=31){this.setProperty('day',day);this.emit('day-selected');}}
	markDay(day:number):void{if(Number.isInteger(day)&&day>=1&&day<=31&&!this.marked.has(day)){this.marked.add(day);this.render();}}
	unmarkDay(day:number):void{if(this.marked.delete(day))this.render();}
	clearMarks():void{this.marked.clear();this.render();}
	getDayIsMarked(day:number):boolean{return this.marked.has(day);}
	private move(months:number):void{
		const {year,month,day}=this.getDate(),date=utcDate(year,month+months,1);
		this.selectMonth(date.getUTCMonth(),date.getUTCFullYear());
		this.selectDay(Math.min(day,utcDate(date.getUTCFullYear(),date.getUTCMonth()+1,0).getUTCDate()));
		this.emit(months===-12?'prev-year':months===12?'next-year':months===-1?'prev-month':'next-month');
	}
	protected override propertyChanged(name:string,value:unknown):void{
		super.propertyChanged(name,value);
		if(['year','month','day','show-heading','show-day-names','no-month-change','show-week-numbers','locale','week-start'].includes(name))this.render();
	}
	private render():void{
		const {year,month,day}=this.getDate(),locale=this.getProperty<string>('locale'),weekStart=this.getProperty<number>('week-start'),weeks=this.getProperty<boolean>('show-week-numbers');
		const header=document.createElement('div');header.className='g-header';
		Object.assign(header.style,{display:'flex',justifyContent:'space-between',alignItems:'center'});
		const change=!this.getProperty('no-month-change');
		const monthLabel=document.createElement('span');
		monthLabel.className='g-label';monthLabel.textContent=new Intl.DateTimeFormat(locale,{month:'long',timeZone:'UTC'}).format(utcDate(year,month,1));
		Object.assign(monthLabel.style,{flex:'0 0 auto',width:'9.5ch',minWidth:'76px',textAlign:'center',padding:'0 2px',whiteSpace:'nowrap',boxSizing:'border-box'});
		const yearLabel=document.createElement('span');
		yearLabel.className='g-label';yearLabel.textContent=String(year);
		Object.assign(yearLabel.style,{flex:'0 0 auto',width:'4.5ch',minWidth:'38px',textAlign:'center',padding:'0 2px',whiteSpace:'nowrap',boxSizing:'border-box'});
		const spacer=document.createElement('span');
		spacer.style.flex='1 1 auto';
		if(change){
			const prevMonth=this.button('\u2039','g-button',()=>this.move(-1));prevMonth.setAttribute('aria-label','Previous month');
			const nextMonth=this.button('\u203a','g-button',()=>this.move(1));nextMonth.setAttribute('aria-label','Next month');
			const prevYear=this.button('\u2039','g-button',()=>this.move(-12));prevYear.setAttribute('aria-label','Previous year');
			const nextYear=this.button('\u203a','g-button',()=>this.move(12));nextYear.setAttribute('aria-label','Next year');
			header.append(prevMonth,monthLabel,nextMonth,spacer,prevYear,yearLabel,nextYear);
		}else{
			header.append(monthLabel,spacer,yearLabel);
		}
		header.hidden=!this.getProperty('show-heading');
		const grid=document.createElement('div');grid.className='g-grid';
		Object.assign(grid.style,{display:'grid',gridTemplateColumns:'repeat('+(weeks?8:7)+',1fr)'});
		if(this.getProperty('show-day-names')){
			if(weeks)grid.append(document.createElement('span'));
			for(let i=0;i<7;i++){const label=document.createElement('span');label.className='day-name';label.textContent=new Intl.DateTimeFormat(locale,{weekday:'short',timeZone:'UTC'}).format(utcDate(2024,0,7+(weekStart+i)%7));grid.append(label);}
		}
		const days=calendarGrid(year,month,weekStart);
		for(const [index,date] of days.entries()){
			if(weeks&&index%7===0){
				// ISO-8601 weeks start on Monday, so a Sunday-start row's first cell
				// belongs to the previous week. Use the middle day of the row instead.
				const n=document.createElement('span');n.className='week-number';n.textContent=String(isoWeek(days[index+3]));grid.append(n);
			}
			const cell=this.button(String(date.day),'g-day day',()=>{
				if(!date.current){if(!change)return;this.selectMonth(date.month,date.year);}
				this.selectDay(date.day);
			});
			cell.classList.toggle('other-month',!date.current);cell.classList.toggle('selected',date.current&&day===date.day);
			cell.classList.toggle('marked',date.current&&this.marked.has(date.day));
			cell.ondblclick=()=>this.emit('day-selected-double-click');grid.append(cell);
		}
		this.element.replaceChildren(header,grid);
	}
}
