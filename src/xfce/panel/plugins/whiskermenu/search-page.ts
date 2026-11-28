// xfce4-whiskermenu-plugin 2.10.1, panel-plugin/search-page.cpp.
// Copyright (C) 2013-2025 Graeme Gott <graeme@gottcode.org>. GPL-2.0-or-later.
// The worker half of SearchPage: matching and ordering. The view half
// (page.ts, SearchPageView) fills the view from the rows set_filter returns.
import {Element} from './element.ts';
import type {Launcher} from './launcher.ts';
import {NO_MATCH,Query} from './query.ts';
import type {RunAction} from './run-action.ts';
import type {SearchAction} from './search-action.ts';
import type {StringList} from './settings-values.ts';

// SearchPage::Match
class Match {
	private relevancy=NO_MATCH;
	constructor(readonly element:Element){}
	update(query:Query):void{this.relevancy=this.element.search(query);}
	static invalid(match:Match):boolean{return match.relevancy===NO_MATCH;}
	static compare(a:Match,b:Match):number{return a.relevancy<b.relevancy?-1:a.relevancy>b.relevancy?1:0;}
}

export interface SearchSettings {
	readonly favorites:StringList;
	readonly recent:StringList;
	readonly searchActions:{values():readonly SearchAction[]};
}
export interface SearchResult {elements:Element[];message:boolean}

export class SearchModel {
	private readonly query=new Query();
	private launchers:Launcher[]=[];
	private matches:Match[]=[];
	constructor(private readonly settings:SearchSettings,readonly runAction:RunAction){}
	getQuery():Query{return this.query;}
	// set_filter; null clears the results. The run action's PATH lookup for
	// the filter must have been prepared (RunAction.prepare)
	setFilter(filter:string|null):SearchResult|null{
		// clear search results for empty filter
		if(filter===null){
			this.query.clear();
			this.matches=[];
			return null;
		}
		// make sure this is a new search
		if(this.query.raw===filter)return null;
		// reset search results if new search does not start with previous search
		if(!this.query.raw||!filter.startsWith(this.query.raw)){
			this.updateSearchOrder();
			this.matches=[new Match(this.runAction),...this.launchers.map(launcher=>new Match(launcher))];
		}else if(!this.matches.some(match=>match.element===this.runAction)){
			this.matches.unshift(new Match(this.runAction));
		}
		this.query.set(filter);
		// create search results
		let searchActionMatches:Match[]=[];
		for(const action of this.settings.searchActions.values()){
			const match=new Match(action);
			match.update(this.query);
			if(!Match.invalid(match))searchActionMatches.push(match);
		}
		// std::stable_sort then std::reverse
		searchActionMatches=stableSort(searchActionMatches).reverse();
		for(const match of this.matches)match.update(this.query);
		this.matches=stableSort(this.matches.filter(match=>!Match.invalid(match)));
		// fall back to non-regex search actions if there are no search results
		let message=false;
		if(!searchActionMatches.length&&!this.matches.length){
			message=true;
			for(const action of this.settings.searchActions.values()){
				if(action.getIsRegex())continue;
				const query=new Query(action.getPattern()+filter);
				const match=new Match(action);
				match.update(query);
				searchActionMatches.push(match);
			}
		}
		return {elements:[...searchActionMatches,...this.matches].map(match=>match.element),message};
	}
	setMenuItems(launchers:Launcher[]):void{
		this.launchers=launchers;
		this.matches=[];
	}
	unsetMenuItems():void{
		this.launchers=[];
		this.matches=[];
	}
	private moveLauncher(desktopId:string,pos:number):number{
		for(let i=pos;i<this.launchers.length;i++){
			if(desktopId===this.launchers[i].getDesktopId()){
				// std::rotate (begin + pos, launcher, launcher + 1)
				const [launcher]=this.launchers.splice(i,1);
				this.launchers.splice(pos,0,launcher);
				pos++;
				break;
			}
		}
		return pos;
	}
	private updateSearchOrder():void{
		const {recent,favorites}=this.settings;
		if(recent.isOrderUnchanged()&&favorites.isOrderUnchanged())return;
		recent.setOrderUnchanged();
		favorites.setOrderUnchanged();
		// reset in case a launcher is no longer in favorites or recent
		this.launchers.sort(Element.compare);
		// move launchers for favorites and recent to front
		let pos=0;
		for(const desktopId of recent.values())pos=this.moveLauncher(desktopId,pos);
		for(const desktopId of favorites.values())pos=this.moveLauncher(desktopId,pos);
	}
}

const stableSort=(matches:Match[])=>[...matches].sort(Match.compare);
