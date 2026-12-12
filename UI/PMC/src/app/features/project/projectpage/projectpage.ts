import { Component, signal, computed } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';

export interface SlideItem {
  id: number;
  sheetNo: string;
  section: 'rotary' | 'rob' | 'execution';
  tag: string;
  title: string;
  imageSrc: string; // Set your image path here (e.g., 'assets/slides/sheet-01.png')
  summary: string;
  keyPoints: string[];
}

@Component({
  selector: 'app-projectpage',
  standalone: true,
  imports: [CommonModule, FormsModule],
  templateUrl: './projectpage.html',
  styleUrls: ['./projectpage.css']
})
export class Projectpage {
  // Signal state management
  searchQuery = signal<string>('');
  selectedSection = signal<string>('all');
  activeModalSlide = signal<SlideItem | null>(null);

  // Generate 62 dummy presentation slides
  slides = signal<SlideItem[]>(this.generate62Slides());

  // Computed filtered list based on search and section filter
  filteredSlides = computed(() => {
    const q = this.searchQuery().toLowerCase().trim();
    const sec = this.selectedSection();

    return this.slides().filter(slide => {
      const matchesSection = sec === 'all' || slide.section === sec;
      const matchesQuery = !q || 
        slide.title.toLowerCase().includes(q) ||
        slide.sheetNo.toLowerCase().includes(q) ||
        slide.tag.toLowerCase().includes(q) ||
        slide.summary.toLowerCase().includes(q) ||
        slide.keyPoints.some(point => point.toLowerCase().includes(q));

      return matchesSection && matchesQuery;
    });
  });

  // Filter handlers
  onSearchChange(query: string) {
    this.searchQuery.set(query);
  }

  onSectionChange(section: string) {
    this.selectedSection.set(section);
  }

  resetFilters() {
    this.searchQuery.set('');
    this.selectedSection.set('all');
  }

  // Modal Handlers
  openModal(slide: SlideItem) {
    this.activeModalSlide.set(slide);
  }

  closeModal() {
    this.activeModalSlide.set(null);
  }

  navigateModal(direction: number) {
    const current = this.activeModalSlide();
    if (!current) return;
    const list = this.filteredSlides();
    const index = list.findIndex(s => s.id === current.id);
    if (index !== -1) {
      const nextIndex = (index + direction + list.length) % list.length;
      this.activeModalSlide.set(list[nextIndex]);
    }
  }

  // Helper generator to populate 62 slide objects with placeholders
  private generate62Slides(): SlideItem[] {
    const sections: ('rotary' | 'rob' | 'execution')[] = ['rotary', 'rob', 'execution'];
    const sectionTags = {
      rotary: 'Elevated Rotary Flyover',
      rob: 'Baiyyappanahalli ROB',
      execution: 'Traffic & Execution'
    };

    return Array.from({ length: 62 }, (_, i) => {
      const pageNum = i + 1;
      const formattedNum = pageNum < 10 ? `0${pageNum}` : `${pageNum}`;
      const sec = sections[i % 3];

      return {
        id: pageNum,
        sheetNo: formattedNum,
        section: sec,
        tag: sectionTags[sec],
        // Clean title without prefixes or suffixes
        title: `${sectionTags[sec]} Details & Analysis`,
        imageSrc: `/assets/slides/Sheet-${formattedNum}.jpg`,
        summary: `Detailed technical overview for Sheet ${formattedNum}. Covers structural specifications, alignment geometry, site execution progress, and urban traffic integration for the B-SMILE project.`,
        keyPoints: [
          `Key Milestone Point A for Sheet ${formattedNum}`,
          `Structural Load & Alignment Parameter B`,
          `Traffic Management & Safety Protocol C`
        ]
      };
    });
  }

  // Scroll to target slide smoothly
  scrollToSheet(sheetNo: string): void {
    // If filters are active, reset them first so all sheets exist in the DOM
    if (this.searchQuery() || this.selectedSection() !== 'all') {
      this.resetFilters();
    }

    // Allow DOM to update before scrolling
    setTimeout(() => {
      const element = document.getElementById(`sheet-${sheetNo}`);
      element?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }, 0);
  }
}